"""Local protocol/adapter checks. Explicit backend source checkout; temporary data only."""

from copy import deepcopy
from io import BytesIO
import base64
import hashlib
import hmac
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[2]
backend=os.environ.get("LCA_TEST_STUDENT_HUB_ROOT")
protocol_only="--protocol-only" in sys.argv
if protocol_only:sys.argv.remove("--protocol-only")
if not backend and not protocol_only:raise RuntimeError("explicit synthetic backend source root required")
sys.path.insert(0,str(ROOT/"plugin-packages"/"campus-assistant"))
from service.protocol import LocalConnection,ServiceFailure,canonical
from service.journal import AdapterJournal
from service.projection import evidence_original,review_decision,review_references,operation_receipt
if not protocol_only:
    sys.path.insert(0,str(Path(backend)/"src"))
    from service.client import BackendFailure,FacadeClient
    from service.runtime import Application
    from student_hub.facade_storage import prepare_existing
    from student_hub.model import ArtifactInput
    from student_hub.store import StudentHubStore


class StubApplication:
    def __init__(self):self.calls=[];self.closed=False
    def open(self,value):self.calls.append(("open",value));return dict(kind="result",value={})
    def conversation(self,value,inputs):self.calls.append(("conversation",value,inputs))
    def call(self,name,value,operation):
        if name!="records":raise ServiceFailure("unsupported-capability")
        self.calls.append((name,value,operation));return dict(kind="result",value={})
    def host(self,kind,request):self.calls.append((kind,request));return dict(kind="error",error="not-found")
    def close(self):self.closed=True


class ProtocolTests(unittest.TestCase):
    def setUp(self):
        self.app=StubApplication();self.key=b"S"*32
        self.server=LocalConnection(self.key,self.app,clock=lambda:1000)
    def signed(self,control,identity="request",expires=2000):
        body=dict(kind="control",id=identity,expiresAtMs=expires,control=control)
        return {**body,"mac":hmac.new(self.key,canonical(body).encode(),hashlib.sha256).hexdigest()}
    def frame(self,value):return self.server.handle(canonical(value).encode())
    def opened(self):
        control=dict(kind="open",bindingId="binding",scope={},config={},sessionId="session")
        return self.frame(self.signed(control))
    def test_only_fresh_main_mac_can_open_or_send_private_requests(self):
        value=self.signed(dict(kind="open",bindingId="binding",scope={},config={},sessionId="session"))
        bad={**value,"mac":"0"*64}
        self.assertEqual(self.frame(bad)["reply"]["error"],"permission-denied");self.assertEqual(self.app.calls,[])
        self.opened();self.assertEqual(len(self.app.calls),1)
        self.assertEqual(self.frame(value)["reply"]["error"],"expired");self.assertEqual(len(self.app.calls),1)
        self.assertEqual(self.frame(self.signed(dict(kind="port",request={}),"expired",expires=1000))["reply"]["error"],"expired")
        result=self.frame(dict(kind="call",id="ordinary",operationId="op",name="issue_action",input={}))
        self.assertEqual(result["reply"]["error"],"unsupported-capability");self.assertEqual(len(self.app.calls),1)
    def test_separates_public_and_signed_control_and_rejects_ambiguous_json(self):
        self.opened()
        self.frame(self.signed(dict(kind="conversation",conversation=None,inputs=[]),"conversation"))
        result=self.frame(self.signed(dict(kind="port",request={"method":"originals.read"}),"port"))
        self.assertEqual(result,dict(kind="port",id="port",reply=dict(kind="error",error="not-found")))
        with self.assertRaises(ServiceFailure):self.server.handle(b'{"id":"a","id":"b","kind":"call"}')
        with self.assertRaises(ServiceFailure):self.server.handle(b"x"*1048577)
        output=BytesIO();self.server.serve(BytesIO(b"unterminated"),output)
        self.assertEqual(output.getvalue(),b"");self.assertTrue(self.app.closed)


class FacadeClientTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name);self.path=self.root/"hub.sqlite3"
        self.store=StudentHubStore(self.path);self.store.initialize()
        self.store.ensure_source("allowed","synthetic","Synthetic source")
        self.store.ensure_source("other","synthetic","Other source")
        self.store.upsert_artifact(ArtifactInput("allowed","a","synthetic","a"*64,dict(text="A😀 synthetic source"),subject="Synthetic"))
        prepared=prepare_existing(self.store,{"account":["allowed"],"other-account":["other"]})
        # Maintenance return shape is inspected below through the application's read-only handshake.
        del prepared
        from student_hub.assistant import StudentHubAssistant
        from student_hub.facade_contract import PROTOCOL_VERSION
        service=StudentHubAssistant.application(self.path)
        ctx=service.authority.open_context(dict(client_id="fixture",session_id="fixture",owner_scope="fixture"),{"account":["allowed"]})
        request=dict(protocol_version=PROTOCOL_VERSION,request_id="description",method="describe",binding=None,operation=None,params=dict(protocol_versions=[PROTOCOL_VERSION]))
        desc=service.handle(request,trusted_context=ctx)["result"];service.close_context(ctx)
        self.config=self.root/"application.toml"
        self.config.write_text('[database]\npath = '+json.dumps(str(self.path))+'\n[application.accounts]\naccount = ["allowed"]\n[application.scans]\nenabled = false\n',encoding="utf-8")
        self.host=dict(bindingId="binding",sessionId="session",scope=dict(owner=dict(userId="user",characterId="character",profileId="profile",dataRootId="root"),worldId=None,projectId=None),
            config={"source-ids":'["allowed"]',"account":"account","backend-instance":desc["instance_id"],"dataset-epoch":desc["dataset_epoch"]})
    def client(self,host=None):
        client=FacadeClient(self.config,host or self.host);self.addCleanup(client.close);return client
    def test_enable_only_handshakes_and_metadata_does_not_emit_originals(self):
        before={path.name:hashlib.sha256(path.read_bytes()).hexdigest() for path in self.root.iterdir() if path.is_file()}
        client=self.client()
        self.assertIn("evidence.describe",client.description["capabilities"])
        page=client.invoke("snapshot",dict(kinds=["evidence"],page_size=20,page_token=None))
        ref=page["records"][0]["value"]["ref"]
        result=client.invoke("evidence.describe",dict(evidence=ref))
        self.assertEqual(result["utf16_count"],result["codepoint_count"]+1)
        self.assertNotIn("synthetic source",json.dumps(result))
        after={path.name:hashlib.sha256(path.read_bytes()).hexdigest() for path in self.root.iterdir() if path.is_file()}
        self.assertEqual(before,after)
    def test_private_read_is_exact_and_old_conversation_is_retired(self):
        client=self.client();client.set_conversation(dict(sessionId="s",revision="r",turnId="t"))
        ref=client.invoke("evidence.list",dict(page_size=20,page_token=None))["records"][0]["value"]["ref"]
        request=client.request("evidence.read",dict(evidence=ref,purpose="model_input",conversation=client.conversation,authorization_id="X"*32,offset=0,max_chars=100))
        with self.assertRaises(BackendFailure):client.send(request)
        granted=client.authorize(request)
        client.set_conversation(dict(sessionId="s",revision="new",turnId="t2"))
        with self.assertRaises(BackendFailure):client.send(granted)
        result=client.read(ref,for_model=True,maximum=100)
        self.assertEqual(result["text"],"text: A😀 synthetic source")
    def test_wrong_epoch_or_foreign_source_never_rebinds_implicitly(self):
        wrong=deepcopy(self.host);wrong["config"]["dataset-epoch"]="foreign"
        with self.assertRaisesRegex(BackendFailure,"identity_mismatch"):self.client(wrong)
        wrong=deepcopy(self.host);wrong["config"]["source-ids"]='["other"]'
        with self.assertRaisesRegex(BackendFailure,"scope_denied"):self.client(wrong)

    def test_changed_source_retires_the_old_hash_before_publishing_a_new_original(self):
        state=self.root/"changed-state";state.mkdir();app=Application(self.config,state);app.open(self.host);self.addCleanup(app.close)
        params=dict(kinds=["evidence"],page_size=10,page_token=None)
        old=app.refresh(params)["publications"][0]["payload"]
        self.store.upsert_artifact(ArtifactInput("allowed","a","synthetic","b"*64,dict(text="Changed source"),subject="Changed title"))
        publications=app.refresh(params)["publications"]
        self.assertEqual(publications[0],dict(method="originals.retire",payload=dict(sources=[old["source"]])))
        self.assertEqual(publications[1]["method"],"originals.offer")
        self.assertGreater(publications[1]["payload"]["source"]["version"],old["source"]["version"])
        self.assertNotEqual(publications[1]["payload"]["source"]["sha256"],old["source"]["sha256"])
    def test_adapter_read_propose_choose_and_cold_operation_reconciliation(self):
        state=self.root/"adapter-state";state.mkdir()
        app=Application(self.config,state);self.addCleanup(app.close);app.open(self.host)
        conversation=dict(sessionId="session",revision="revision",turnId="turn")
        page=app.refresh(dict(kinds=["evidence"],page_size=10,page_token=None))
        self.assertEqual(page["warnings"],[])
        original=page["publications"][0]["payload"]
        envelope=dict(protocolVersion=1,instance=dict(pluginId="campus-assistant",instanceId="instance",generation=1),bindingId="binding",capabilityLease="lease",conversation=conversation)
        grant=dict(id="read",original=original,instance=envelope["instance"],scope=self.host["scope"],route="isolated",purpose="extract",conversation=conversation,sourceLeaseId="source-lease",maxChars=24000,expiresAtMs=app.clock()+60000)
        request={**envelope,"method":"originals.read","operationId":"read","requestHash":"a"*64,"payload":dict(grant=grant,start=0)}
        result=app.host("port",request);chunk=result["chunk"]
        reference=page["page"]["records"][0]["value"]["ref"]
        content=dict(title="Synthetic assignment",item_type="task",course=None,source_ids=["allowed"],deadline=None,desired_finish=None,event_start=None,event_end=None,timezone="Asia/Shanghai",location=None,all_day=False,calendar_role="advisory",hard_deadline=False,estimated_minutes=25,priority=2,not_before=None,planned_start=None,planned_end=None)
        params=dict(params=dict(proposals=[dict(client_key="candidate",target=None,operation="create",content=content,citations=[dict(inputId="read")])]),expected=[dict(kind="evidence",id=reference["id"],version=reference["version"])])
        with self.assertRaisesRegex(ServiceFailure,"permission-denied"):app.call("triage.submit",params,"proposal-operation")
        success=dict(id="read",source=original["source"],conversation=conversation,start=0,end=chunk["end"],sha256=chunk["sha256"],expiresAtMs=grant["expiresAtMs"])
        app.conversation(conversation,[success])
        receipt=app.call("triage.submit",params,"proposal-operation")["value"]
        self.assertEqual(receipt["status"],"committed");self.assertNotIn("lease",receipt)
        refreshed=app.refresh(dict(kinds=["item","review"],page_size=20,page_token=None))
        self.assertEqual(refreshed["warnings"],[])
        decision=next(value["payload"] for value in refreshed["publications"] if value["method"]=="decisions.publish")
        option=decision["options"][0]["key"]
        choice={**envelope,"method":"decisions.resolve","operationId":"choice-operation","requestHash":"b"*64,
            "payload":dict(decision=decision,proof=dict(optionKey=option,privateChoiceMarker="must-not-persist"))}
        outcome=app.host("port",choice)
        self.assertEqual(outcome["operation"]["outcome"],"committed")
        item=app.call("items.get",dict(id=next(ref["id"] for ref in receipt["result_refs"] if ref["kind"]=="item")),"read")["value"]
        timetable=app.call("timetable.describe",{},"read")["value"]["ref"]
        window=dict(start="2030-01-01T00:00:00+00:00",end="2030-01-01T04:00:00+00:00",timezone="Asia/Shanghai")
        planned=app.call("planning.propose",dict(params=dict(window=window,availability=[window],items=[item["ref"]],timetable=timetable,
            max_session_minutes=50,min_session_minutes=25,break_minutes=10,buffer_percent=20,default_estimated_minutes=60,deadline_buffer_minutes=60),
            expected=[item["ref"],timetable]),"planning-operation")["value"]
        self.assertEqual(planned["status"],"committed")
        plan=app.call("planning.get",dict(id=planned["result_refs"][0]["id"]),"read")["value"]
        self.assertTrue(plan["blocks"])
        def choose_action(name,params,expected,operation):
            prepared=app.call("action.prepare",dict(action=name,params=params,expected=expected),"prepare-"+operation)["value"]
            card=prepared["publications"][0]["payload"]
            private={**envelope,"method":"decisions.resolve","operationId":operation,"requestHash":hashlib.sha256(operation.encode()).hexdigest(),
                "payload":dict(decision=card,proof=dict(optionKey="execute"))}
            return app.host("port",private)
        chosen=choose_action("planning.accept",dict(plan=plan["ref"],inputs_hash=plan["inputs_hash"]),[plan["ref"]],"accept-plan")
        self.assertEqual(chosen["operation"]["outcome"],"committed")
        self.assertTrue(any(row["method"]=="schedules.publish" and all(block["state"]=="confirmed" for block in row["payload"]["items"]) for row in chosen["publications"]))
        self.assertEqual(app.call("planning.get",dict(id=plan["ref"]["id"]),"read")["value"]["state"],"accepted")
        exported=choose_action("exports.prepare",dict(mime="text/markdown",window=window,sources=[item["ref"]]),[item["ref"]],"export-document")
        self.assertEqual(exported["operation"]["outcome"],"committed")
        self.assertTrue(any(row["method"]=="artifacts.offer" for row in exported["publications"]))
        published=app.call("exports.offer",dict(operationId="export-document"),"offer")["value"]
        self.assertEqual(published["export"]["external_sync_status"],"none")
        offer=published["publications"][0]["payload"];received=b""
        while len(received)<offer["bytes"]:
            piece=app.host("artifact",{**envelope,"method":"artifacts.read","payload":dict(grant=dict(id="artifact-grant",offer=offer),offset=len(received),maximumBytes=43)})["chunk"]
            data=base64.b64decode(piece["base64"])
            self.assertEqual(hashlib.sha256(data).hexdigest(),piece["sha256"]);received+=data
        self.assertEqual(hashlib.sha256(received).hexdigest(),offer["sha256"])
        self.assertIn(b"Synthetic assignment",received)
        raw=(state/"mappings.jsonl").read_text(encoding="utf-8")
        for secret in ("must-not-persist","capabilityLease","sourceLeaseId","choice_id","authorization_id","text: A😀 synthetic source"):
            self.assertNotIn(secret,raw)
        app.close()
        host=deepcopy(self.host);host["sessionId"]="cold-session"
        fresh=Application(self.config,state);self.addCleanup(fresh.close);fresh.open(host)
        query={**envelope,"method":"operations.reconcile","operationId":"query-operation","requestHash":"c"*64,
            "payload":dict(operationId="choice-operation",requestHash="b"*64)}
        reconciled=fresh.host("port",query)
        self.assertEqual(reconciled["operation"],outcome["operation"])
        self.assertTrue(any(row["method"]=="records.publish" for row in reconciled["publications"]))
        self.assertEqual(fresh.inputs,{})

    def test_two_adapter_clients_share_scan_but_cancel_only_their_own_interest(self):
        from student_hub.facade_scan_runner import ScanRunner
        fixture=self.root/"scan-fixture.json"
        fixture.write_text(json.dumps(dict(sources={"allowed":dict(enabled=True,delay_seconds=1.5,artifacts=[dict(external_id="scan",title="Scanned fixture",text="Synthetic worker body")])})),encoding="utf-8")
        runner=ScanRunner(fixture,fixtures=True)
        self.config.write_text(self.config.read_text().replace("enabled = false","enabled = true"),encoding="utf-8")
        def stop_workers():
            for process in runner.processes:
                try:process.wait(timeout=6)
                except Exception:process.terminate();process.wait(timeout=5)
        self.addCleanup(stop_workers)
        with patch("student_hub.facade_scan_runner.ScanRunner",return_value=runner):
            apps=[]
            for suffix in ("a","b"):
                state=self.root/suffix;state.mkdir();host=deepcopy(self.host);host["bindingId"]="binding-"+suffix
                app=Application(self.config,state);app.open(host);self.addCleanup(app.close);apps.append(app)
        self.assertEqual(runner.processes,[])
        def choose(app,name,params,op):
            prepared=app.call("action.prepare",dict(action=name,params=params,expected=[]),"prepare-"+op)["value"]
            card=prepared["publications"][0]["payload"]
            return app.host("port",dict(bindingId=app.binding,method="decisions.resolve",operationId=op,requestHash=hashlib.sha256(op.encode()).hexdigest(),
                conversation=dict(sessionId="session",revision="revision",turnId="turn"),payload=dict(decision=card,proof=dict(optionKey="execute"))))
        params=dict(scopes=[dict(source_id="allowed",course_ids=[],registry_only=False)],limit=10)
        with patch.dict(os.environ,{"PYTHONPATH":str(Path(backend)/"src")}):
            self.assertEqual(choose(apps[0],"scans.start",params,"start-a")["operation"]["outcome"],"committed")
            self.assertEqual(choose(apps[1],"scans.start",params,"start-b")["operation"]["outcome"],"committed")
        first=apps[0].scan_status(dict(operationId="start-a",pageToken=None));second=apps[1].scan_status(dict(operationId="start-b",pageToken=None))
        self.assertEqual(first["ref"]["id"],second["ref"]["id"]);self.assertEqual(first["ownership"],"created");self.assertEqual(second["ownership"],"attached")
        self.assertNotIn("lease",first);self.assertEqual(len(runner.processes),1)
        self.assertEqual(choose(apps[0],"scans.cancel",dict(operationId="start-a"),"cancel-a")["operation"]["outcome"],"committed")
        self.assertEqual(apps[0].scan_status(dict(operationId="start-a",pageToken=None))["interest"]["state"],"released")
        other=apps[1].scan_status(dict(operationId="start-b",pageToken=None))
        self.assertEqual(other["interest"]["state"],"active");self.assertNotEqual(other["worker_stop"],"requested")
        runner.processes[0].wait(timeout=6)
        other=apps[1].scan_status(dict(operationId="start-b",pageToken=None))
        self.assertEqual(other["status"],"succeeded");self.assertTrue(other["components"][0]["evidence"])
        for app in apps:
            raw=app.journal.path.read_text(encoding="utf-8")
            self.assertNotIn('"lease_id"',raw);self.assertNotIn('"authorization_id"',raw)

    def test_definite_rejection_and_lost_receipt_are_distinct_and_never_reexecuted(self):
        state=self.root/"state";state.mkdir();app=Application(self.config,state);app.open(self.host);self.addCleanup(app.close)
        app.conversation(dict(sessionId="session",revision="revision",turnId="turn"),[])
        evidence=app.client.invoke("evidence.list",dict(page_size=10,page_token=None))["records"][0]["value"]["ref"]
        params=dict(evidence=evidence,disposition="ignore",reason="Synthetic test")
        expected=[dict(kind="evidence",id=evidence["id"],version=evidence["version"])]
        original=app.client.send;dispatched=[]
        def lose(request):
            dispatched.append(request["method"]);result=original(request)
            if request["method"]=="evidence.disposition.propose":raise BackendFailure("outcome_unknown")
            return result
        with patch.object(app.client,"send",side_effect=lose):
            with self.assertRaisesRegex(BackendFailure,"outcome_unknown"):
                app._operation("lost","evidence.disposition.propose",params,expected)
            recovered=app.call("operation.get",dict(operationId="lost"),"query")["value"]
            self.assertEqual(recovered["status"],"committed")
            self.assertEqual(app._operation("lost","evidence.disposition.propose",params,expected)["operation_id"],recovered["operation_id"])
        self.assertEqual(dispatched.count("evidence.disposition.propose"),1)
        params["evidence"]=app.client.invoke("evidence.list",dict(page_size=10,page_token=None))["records"][0]["value"]["ref"]
        stale=[{**expected[0],"version":99999}]
        rejected=app._operation("stale","evidence.disposition.propose",params,stale)
        self.assertEqual(rejected["status"],"rejected");self.assertEqual(rejected["error_code"],"stale_version")
        self.assertEqual(app.call("operation.get",dict(operationId="stale"),"query")["value"],app.client.safe_receipt(rejected))

    def test_attachment_bytes_stay_private_and_a_new_turn_revokes_the_choice(self):
        state=self.root/"attachment-state";state.mkdir();app=Application(self.config,state);app.open(self.host);self.addCleanup(app.close)
        evidence=app.client.invoke("evidence.list",dict(page_size=10,page_token=None))["records"][0]["value"]["ref"]
        self.store.record_attachment_extracts(evidence["id"],[dict(part_index=1,filename="report.pdf",content_type="application/pdf",byte_size=123,
            sha256="b"*64,status="extracted",text_content="Private extracted attachment 😀",warnings=[])],expected_artifact_version=1)
        page=app.refresh(dict(kinds=["evidence"],page_size=10,page_token=None))
        evidence=page["page"]["records"][0]["value"]["ref"]
        attachment=next(item for item in app.call("attachments.list",dict(evidence=evidence),"list")["value"] if item["state"]=="available")
        action=dict(action="attachments.prepare_read",params=dict(attachment=attachment["ref"],evidence=evidence,part_hash=attachment["part_hash"]),
            expected=[attachment["ref"],dict(kind="evidence",id=evidence["id"],version=evidence["version"])])
        card=app.call("action.prepare",action,"prepare-attachment")["value"]["publications"][0]["payload"]
        self.assertEqual(app.call("action.prepare",action,"prepare-attachment")["value"]["publications"][0]["payload"],card)
        another=app.call("action.prepare",action,"new-explicit-preparation")["value"]["publications"][0]["payload"]
        self.assertNotEqual(another["id"],card["id"])
        with self.assertRaisesRegex(ServiceFailure,"idempotency-conflict"):
            app.call("action.prepare",{**action,"params":{**action["params"],"part_hash":"a"*64}},"prepare-attachment")
        conversation=dict(sessionId="s",revision="r",turnId="t")
        resolved=app.host("port",dict(bindingId=app.binding,method="decisions.resolve",operationId="read-attachment",requestHash="a"*64,conversation=conversation,
            payload=dict(decision=card,proof=dict(optionKey="execute"))))
        self.assertEqual(resolved["operation"]["outcome"],"committed")
        self.assertTrue(any(row["method"]=="artifacts.offer" for row in resolved["publications"]))
        offered=app.call("attachments.offer",dict(operationId="read-attachment"),"offer")["value"]
        self.assertNotIn("Private extracted",json.dumps(offered))
        offer=offered["publications"][0]["payload"]
        request=dict(bindingId=app.binding,method="artifacts.read",payload=dict(grant=dict(id="read",offer=offer),offset=0,maximumBytes=16))
        chunk=app.host("artifact",request)["chunk"]
        self.assertEqual(len(base64.b64decode(chunk["base64"])),16)
        complete=app.host("artifact",{**request,"payload":{**request["payload"],"maximumBytes":offer["bytes"]}})["chunk"]
        body=base64.b64decode(complete["base64"])
        self.assertIn("Private extracted attachment 😀".encode(),body);self.assertEqual(hashlib.sha256(body).hexdigest(),offer["sha256"])
        app.conversation({**conversation,"turnId":"next"},[])
        with self.assertRaisesRegex(BackendFailure,"conversation_retired"):app.host("artifact",request)
        raw=app.journal.path.read_text(encoding="utf-8")
        self.assertNotIn("Private extracted attachment",raw);self.assertNotIn('"read_grant"',raw)


class MappingTests(unittest.TestCase):
    def test_long_titles_and_combined_option_targets_remain_complete(self):
        reference=dict(id="_evidence",version=4,source_id="source",content_hash="a"*64)
        evidence=dict(ref=reference,title="😀"*16000)
        metadata=dict(evidence=reference,normalized_text_hash="b"*64,codepoint_count=10,utf16_count=11)
        original=evidence_original("binding",evidence,metadata,9,1000)
        self.assertEqual(original["title"],evidence["title"]);self.assertEqual(original["totalChars"],11)
        self.assertEqual(original["source"]["sha256"],"b"*64)
        review=dict(ref=dict(kind="review",id="review",version=7),title=evidence["title"],prompt="确认全部影响",status="open",evidence=[reference],
          options=[dict(key="accept",label="接受",effects=[dict(effect="accept_change",targets=[dict(kind="revision",id="revision",version=8)]),dict(effect="acknowledge_review",targets=[dict(kind="review",id="review",version=1)])])])
        details={"revision:revision":dict(before=dict(deadline="2030-01-01",location="旧地点"),after=dict(deadline="2030-01-02",location="新地点"))}
        decision=review_decision("binding",review,details,4,1000)
        self.assertIn("旧地点",decision["options"][0]["effect"]);self.assertIn("新地点",decision["options"][0]["effect"])
        self.assertEqual(decision["title"],review["title"])
        self.assertEqual(next(ref for ref in review_references(review) if ref["kind"]=="review")["version"],7)
        with self.assertRaisesRegex(ServiceFailure,"not-found"):review_decision("binding",review,{},4,1000)
        with self.assertRaises(ServiceFailure):evidence_original("binding",{**evidence,"title":"x"*32001},metadata,9,1000)
    def test_unknown_operations_keep_the_original_id_hash_and_possible_effect(self):
        request=dict(operationId="same-op",requestHash="c"*64)
        receipt=dict(status="outcome_unknown",error_code="outcome_unknown",operation_id="backend-op",affected=[])
        mapped=operation_receipt("binding",request,receipt,1000)
        self.assertEqual(mapped["outcome"],"outcome_unknown");self.assertEqual(mapped["effect"],"possible")
        self.assertEqual(mapped["error"],"outcome-unknown");self.assertEqual(mapped["operationId"],"same-op")
        self.assertEqual(mapped["requestHash"],"c"*64)
    def test_mapping_journal_is_append_only_and_reconciles_two_instances(self):
        with tempfile.TemporaryDirectory() as root:
            first=AdapterJournal(root);second=AdapterJournal(root)
            first.update("operation","op",lambda old:dict(state="intent",hash="a"*64))
            prefix=first.path.read_bytes()
            self.assertEqual(second.get("operation","op")["state"],"intent")
            second.update("operation","op",lambda old:{**old,"state":"settled"})
            self.assertTrue(first.path.read_bytes().startswith(prefix))
            self.assertEqual(first.get("operation","op")["state"],"settled")
            before=first.path.read_bytes()
            first.update("operation","op",lambda old:old)
            self.assertEqual(first.path.read_bytes(),before)
            with first.path.open("ab") as stream:stream.write(b'{"torn"')
            damaged=first.path.read_bytes()
            with self.assertRaises(ServiceFailure):first.get("operation","op")
            self.assertEqual(first.path.read_bytes(),damaged)


class BookProjectionTests(unittest.TestCase):
    def setUp(self):
        from service import views
        self.views=views
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.app=Application(Path(self.temp.name)/"unused.toml",Path(self.temp.name));self.app.binding="binding"
        self.app.journal=AdapterJournal(Path(self.temp.name))
        self.content=dict(title="完整课程标题；"*80,item_type="task",course="合成课程",source_ids=["synthetic"],deadline=None,desired_finish=None,event_start=None,event_end=None,
            timezone="Asia/Shanghai",location=None,all_day=False,calendar_role="advisory",hard_deadline=False,estimated_minutes=None,priority=2,not_before=None,planned_start=None,planned_end=None)
    def test_full_item_types_dates_cancellation_and_revision_stay_distinct(self):
        for kind in ("task","deadline","event","announcement"):
            content={**self.content,"item_type":kind,"deadline":dict(kind="date",value="2030-01-02"),
                "event_start":dict(kind="unresolved",source_text="下周三",reason="missing_timezone")}
            after={**content,"title":"改后的完整标题","deadline":None}
            item=dict(ref=dict(kind="item",id=kind,version=2),accepted=content,business_status="cancelled",review_status="open",overdue=None,
                proposed=[dict(ref=dict(kind="revision",id=kind+"-revision",version=1),before=content,after=after,operation="reschedule",state="proposed")])
            rows=self.views.project(self.app,"item",item)
            self.assertEqual(rows[0]["title"],content["title"]);self.assertEqual(rows[0]["status"]["label"],"已取消")
            fields={row["label"]:row["value"] for row in rows[0]["fields"]}
            self.assertEqual(fields["生效：截止"],"2030-01-02（仅日期）")
            self.assertIn("缺少时区",fields["生效：开始"]);self.assertEqual(fields["生效：期望完成"],"未提供日期")
            changed={row["label"]:row["value"] for row in rows[1]["fields"]}
            self.assertEqual(changed["原：标题"],content["title"]);self.assertEqual(changed["新：标题"],after["title"])
            self.assertEqual(changed["新：截止"],"未提供日期")
    def test_stale_overloaded_plan_keeps_all_gaps_without_inventing_old_titles(self):
        old=dict(kind="item",id="old-item",version=1)
        item=dict(ref=old,accepted=self.content,proposed=[])
        self.app._cache([dict(kind="item",value=item)])
        self.app._cache([dict(kind="item",value={**item,"ref":{**old,"version":2},"accepted":{**self.content,"title":"NEW TITLE"}})])
        plan=dict(ref=dict(kind="plan",id="plan",version=2),state="stale",window=dict(start="2030-01-01T00:00:00Z",end="2030-01-01T01:00:00Z",timezone="Asia/Shanghai"),
            capacity=dict(explicit_minutes=60,busy_minutes=20,buffer_minutes=8,usable_minutes=32,scheduled_minutes=25,break_minutes=0),accepted_at=None,blocks=[],
            unscheduled=[dict(item=old,remaining_minutes=55,reason="capacity"),dict(item={**old,"id":"missing"},remaining_minutes=30,reason="unresolved_date")],
            assumptions=["估时未知时采用 60 分钟"],warnings=["截止前排不下，请重新取舍"])
        with patch.object(self.app,"_target",side_effect=ServiceFailure("stale-version")):
            publications=self.views.plan(self.app,plan)
        records=publications[0]["payload"]["items"];gaps=[row for row in records if row["category"]=="计划缺口"]
        self.assertEqual(len(gaps),2);self.assertEqual(gaps[0]["title"],self.content["title"])
        self.assertIn("标题未缓存",gaps[1]["title"]);self.assertNotIn("NEW TITLE",canonical(records))
        self.assertIn("55 分钟",canonical(gaps));self.assertIn("30 分钟",canonical(gaps))
        self.assertEqual(publications[-1]["payload"]["sourceHealth"],"stale")
        self.assertEqual(len([row for row in records if row["category"] in {"计划假设","计划提醒"}]),2)
    def test_large_projection_splits_without_losing_titles_or_inventing_completeness(self):
        rows=[self.views.record(self.app,"item:"+str(index),index,"完整标题"+str(index)+"文"*1500,"任务","active",[]) for index in range(180)]
        pages=self.views.pages(self.app,"campus.items","校园记录",rows,seed="first",previous=None,as_of=1000,complete=True,health="partial",summary="部分来源不可用")
        self.assertGreater(len(pages),1);self.assertEqual([row for page in pages for row in page["payload"]["items"]],rows)
        for index,page in enumerate(pages):
            payload=page["payload"]
            self.assertLess(len(canonical(payload).encode("utf-8")),262144)
            self.assertEqual(payload["previousCursor"],pages[index-1]["payload"]["cursor"] if index else None)
            self.assertEqual(payload["complete"],index==len(pages)-1);self.assertEqual(payload["health"],"partial")


if __name__=="__main__":unittest.main(defaultTest=("ProtocolTests","MappingTests") if protocol_only else None)
