"""Student Hub domain adapter for the generic signed local-service channel."""

from copy import deepcopy
from datetime import datetime,timezone
import base64
import hashlib
import secrets
from .client import BackendFailure,FacadeClient,identifier
from .journal import AdapterJournal
from .projection import evidence_original,entity_id,review_decision,review_references,operation_receipt,export_offer,units
from .protocol import ServiceFailure,canonical,sha,error_code
from . import actions,views


READS=("snapshot","changes","items.get","reviews.list","evidence.list","evidence.describe","courses.list",
       "attachments.list","timetable.describe","schedule.preview","planning.inputs.get","planning.get","brief.get","exports.get")
PROPOSALS=("triage.submit","evidence.disposition.propose","planning.inputs.propose","planning.propose","items.progress.propose")
METHODS=[dict(name=name,effect="read") for name in (*READS,"refresh","operation.get","scan.status","exports.offer","attachments.offer")]+[dict(name=name,effect="proposal") for name in (*PROPOSALS,"action.prepare")]


class Application:
    def __init__(self,config_path,state_root,clock=None):
        self.config_path=config_path;self.state_root=state_root
        self.clock=clock or (lambda:int(datetime.now(timezone.utc).timestamp()*1000))
        self.client=None;self.binding=None;self.journal=None;self.current_conversation=None
        self.reads={};self.inputs={}

    def open(self,host):
        if self.client is not None:raise ServiceFailure("conflict")
        self.client=FacadeClient(self.config_path,host)
        self.binding=host["bindingId"];self.journal=AdapterJournal(self.state_root)
        description=self.client.description;identity=self.client.binding["identity"]
        return dict(kind="description",description=dict(protocol="lca-service.v1",identity=dict(providerId="student-hub",
            instanceId=identity["instance_id"],datasetEpoch=identity["dataset_epoch"],accountScope=identity["account_scope"]),
            methods=METHODS,capabilities=description["capabilities"]))

    def close(self):
        if self.client:self.client.close()
        self.client=None;self.inputs.clear();self.reads.clear()

    def conversation(self,conversation,inputs):
        if self.client is None:raise ServiceFailure("inactive")
        self.client.set_conversation(conversation)
        if conversation!=self.current_conversation:self.reads.clear()
        self.current_conversation=deepcopy(conversation)
        accepted={}
        if not isinstance(inputs,list) or len(inputs)>32:raise ServiceFailure("invalid")
        for item in inputs:
            saved=self.reads.get(item.get("id")) if isinstance(item,dict) else None
            if not saved or not saved["for_model"] or item.get("conversation")!=conversation or item.get("expiresAtMs",0)<=self.clock():continue
            if item.get("source")!=saved["source"] or item.get("start")!=0 or item.get("end")!=saved["utf16_count"] or item.get("sha256")!=saved["sha256"]:continue
            if set(item)!={"id","source","conversation","start","end","sha256","expiresAtMs"}:continue
            accepted[item["id"]]=saved
        self.inputs=accepted

    def _cache(self,records):
        for record in records:
            kind=record["kind"];value=record["value"]
            if kind=="tombstone":
                key=entity_id(value["ref"])
                self.journal.update("record",key,lambda _old:dict(retired=True,ref=value["ref"]))
                continue
            ref=value.get("ref") or dict(kind="source",id=value["source_id"],version=value["version"])
            self.journal.update("record",kind+":"+ref["id"],lambda _old:value)
            if kind=="item":self.journal.update("record-version",sha(ref),lambda _old:value)
            if kind=="item":
                for revision in value["proposed"]:
                    self.journal.update("revision-parent",revision["ref"]["id"],lambda _old,identity=ref["id"]:identity)

    def _target(self,reference):
        kind=reference["kind"];identity=reference["id"]
        if kind=="item":
            value=self.client.invoke("items.get",dict(id=identity))
            self._cache([dict(kind="item",value=value)])
        elif kind=="revision":
            parent=self.journal.get("revision-parent",identity)
            if parent is None:raise ServiceFailure("not-found")
            item=self.client.invoke("items.get",dict(id=parent))
            value=next((entry for entry in item["proposed"] if entry["ref"]["id"]==identity),None)
        elif kind=="plan":value=self.client.invoke("planning.get",dict(id=identity))
        elif kind=="planning_input":value=self.client.invoke("planning.inputs.get",dict(id=identity))
        elif kind=="timetable":value=self.client.invoke("timetable.describe",{})
        else:value=self.journal.get("record",entity_id(reference))
        if value is None or value.get("retired"):raise ServiceFailure("not-found")
        actual=value.get("ref") or dict(kind="source",id=value["source_id"],version=value["version"])
        if kind=="evidence":actual=dict(kind="evidence",id=actual["id"],version=actual["version"])
        if actual!=reference:raise ServiceFailure("stale-version")
        return value

    def _offer(self,kind,key,data,make):
        now=self.clock();signature=sha(data)
        def changed(old):
            if old and old["signature"]==signature and old["expires"]>now:return old
            version=(old["version"] if old else 0)+1;expires=now+3600000
            return dict(signature=signature,version=version,expires=expires,data=data,offer=make(version,expires))
        return self.journal.update(kind,key,changed)

    def refresh(self,params):
        page=self.client.invoke("snapshot",params);self._cache(page["records"])
        publications=[];warnings=[]
        for record in page["records"]:
            value=record["value"]
            try:
                if record["kind"]=="evidence" and value["content_available"] and value["state"]!="retired":
                    metadata=self.client.invoke("evidence.describe",dict(evidence=value["ref"]))
                    prior=self.journal.get("original",value["ref"]["id"])
                    row=self._offer("original",value["ref"]["id"],dict(evidence=value,metadata=metadata),
                        lambda version,expires:evidence_original(self.binding,value,metadata,version,expires))
                    if prior and prior["offer"]["source"]!=row["offer"]["source"]:
                        publications.append(dict(method="originals.retire",payload=dict(sources=[prior["offer"]["source"]])))
                    publications.append(dict(method="originals.offer",payload=row["offer"]))
                elif record["kind"]=="evidence" or record["kind"]=="tombstone" and value["ref"]["kind"]=="evidence":
                    prior=self.journal.get("original",value["ref"]["id"])
                    if prior:publications.append(dict(method="originals.retire",payload=dict(sources=[prior["offer"]["source"]])))
                elif record["kind"]=="tombstone" and value["ref"]["kind"]=="review":
                    prior=self.journal.get("review",value["ref"]["id"])
                    if prior:publications.append(dict(method="decisions.withdraw",payload=dict(id=prior["offer"]["id"],version=prior["version"])))
                elif record["kind"]=="review" and value["status"] in {"open","asked","snoozed"}:
                    details={entity_id(ref):self._target(ref) for ref in review_references(value) if ref["kind"] not in {"review","evidence"}}
                    row=self._offer("review",value["ref"]["id"],dict(review=value,details=details),
                        lambda version,expires:review_decision(self.binding,value,details,version,expires))
                    publications.append(dict(method="decisions.publish",payload=row["offer"]))
                elif record["kind"]=="review":
                    row=self.journal.get("review",value["ref"]["id"])
                    if row:publications.append(dict(method="decisions.withdraw",payload=dict(id=row["offer"]["id"],version=row["version"])))
            except (BackendFailure,ServiceFailure) as error:
                warnings.append(dict(kind=record["kind"],id=value.get("ref",{}).get("id"),error=error_code(error)))
        try:publications.extend(views.refresh(self,params,page))
        except (BackendFailure,ServiceFailure) as error:
            warnings.append(dict(kind="records",error=error_code(error)))
            publications.extend(views.pages(self,"campus."+".".join(sorted(set(params["kinds"]))),"校园记录",[],
                seed=dict(snapshot=page["snapshot_cursor"],failed=True),previous=None,as_of=views.timestamp(page["as_of"]),complete=False,health="failed",
                summary="本页无法完整显示。请缩小读取范围并重新核对；已有记录继续作为历史保留。"))
        return dict(page=page,publications=publications,warnings=warnings)

    def _operation(self,operation_id,method,params,expected,*,host_request=None):
        key=identifier(operation_id)
        semantic=sha(dict(method=method,params=params,expected=expected,host_hash=host_request["requestHash"] if host_request else None))
        old=self.journal.get("operation",key)
        if old:
            if old["semantic"]!=semantic:raise ServiceFailure("idempotency-conflict")
            return self._reconcile(old)
        request=self.client.request(method,params,expected=expected,operation_id="lca.op."+key)
        # Store only reconciliation identifiers. No capability lease, choice proof,
        # read grant, session binding or private receipt enters this journal.
        intent=dict(semantic=semantic,nonce=secrets.token_hex(16),
            backend=dict(operation_id=request["operation"]["id"],request_hash=request["operation"]["request_hash"]),
            host={key:host_request[key] for key in ("operationId","requestHash")} if host_request else None,
            origin=deepcopy(host_request["payload"]["decision"]["source"]) if host_request else None)
        saved=self.journal.update("operation",key,lambda existing:existing or intent)
        if saved!=intent:
            if saved["semantic"]!=semantic:raise ServiceFailure("idempotency-conflict")
            return self._reconcile(saved)
        # Intent is fsynced before dispatch. An interruption here is deliberately
        # uncertain and later queries the original operation, never resends it.
        try:
            if host_request and (method in actions.CHOICES or method in {"reviews.resolve","scans.start"}):request=self.client.authorize(request)
            return self.client.send(request)
        except BackendFailure as error:
            # Only definitive pre-effect backend failures become terminal local
            # rejections. Transport/storage uncertainty retains the original intent.
            definite={"invalid_request","stale_version","scope_denied","source_retired","choice_required","choice_expired","choice_mismatch",
                      "conversation_retired","not_found","content_changed","limit_exceeded","plan_stale","capability_unavailable","not_owner","lease_expired","busy"}
            if error.code not in definite:raise
            receipt=self.local_receipt(saved,"rejected",error.code)
            self.journal.update("operation",key,lambda existing:{**existing,"settled":receipt})
            return receipt

    def _reconcile(self,intent):
        if "settled" in intent:return deepcopy(intent["settled"])
        return self.client.invoke("operations.get",intent["backend"])

    def local_receipt(self,intent,status,error=None):
        return dict(operation_id=intent["backend"]["operation_id"],request_hash=intent["backend"]["request_hash"],
            identity=deepcopy(self.client.binding["identity"]),status=status,error_code=error,affected=[],result_refs=[],
            lease=None,read_grant=None,delivery=None,recorded_at=datetime.fromtimestamp(self.clock()/1000,timezone.utc).isoformat(),external_write=False)

    def scan_lease(self,operation_id):
        intent=self.journal.get("operation",identifier(operation_id))
        if not intent:raise ServiceFailure("not-found")
        lease=self._reconcile(intent).get("lease")
        if not lease:raise ServiceFailure("not-found")
        return lease

    def scan_status(self,params):
        if not isinstance(params,dict) or set(params)!={"operationId","pageToken"}:raise ServiceFailure("invalid")
        lease=self.scan_lease(params["operationId"])
        scan=self.client.invoke("scans.result",dict(job_id=lease["job_id"],lease_id=lease["id"],page_token=params["pageToken"]))
        # Ownership and stop state are visible; the reusable lease token is private.
        return {**{key:value for key,value in scan.items() if key!="lease"},
                "interest":{key:scan["lease"][key] for key in ("role","expires_at","state")}}

    def call(self,name,params,operation_id):
        if self.client is None:raise ServiceFailure("inactive")
        if name in READS:
            result=self.client.invoke(name,params)
            if name in {"snapshot","changes","reviews.list","evidence.list","courses.list"}:self._cache(result["records"])
            if name=="items.get":self._cache([dict(kind="item",value=result)])
            if name=="attachments.list":self._cache([dict(kind="attachment",value=item) for item in result])
            if name=="planning.get":result={**result,"publications":views.plan(self,result)}
        elif name=="refresh":result=self.refresh(params)
        elif name=="action.prepare":result=actions.prepare(self,params,operation_id)
        elif name=="scan.status":result=self.scan_status(params)
        elif name=="exports.offer":
            if not isinstance(params,dict) or set(params)!={"operationId"}:raise ServiceFailure("invalid")
            intent=self.journal.get("operation",identifier(params["operationId"]))
            if not intent or not intent.get("origin"):raise ServiceFailure("not-found")
            receipt=self._reconcile(intent)
            references=[ref for ref in receipt["result_refs"] if ref["kind"]=="export"]
            if receipt["status"]!="committed" or len(references)!=1:raise ServiceFailure("not-found")
            export=self.client.invoke("exports.get",dict(id=references[0]["id"]))
            row=self._offer("export",export["ref"]["id"],export,lambda version,expires:export_offer(intent["origin"],export,version,expires))
            result=dict(export=export,publications=[dict(method="artifacts.offer",payload=row["offer"])])
        elif name=="attachments.offer":
            if not isinstance(params,dict) or set(params)!={"operationId"}:raise ServiceFailure("invalid")
            intent=self.journal.get("operation",identifier(params["operationId"]))
            if not intent or not intent.get("origin"):raise ServiceFailure("not-found")
            read_grant=self._reconcile(intent).get("read_grant")
            if not read_grant:raise ServiceFailure("not-found")
            attachment=self._target(read_grant["object"])
            if attachment["mime"]!="text/plain" or not read_grant["byte_size"]:raise ServiceFailure("unsupported-capability")
            expires=int(datetime.fromisoformat(read_grant["expires_at"]).timestamp()*1000)
            if expires<=self.clock():raise ServiceFailure("expired")
            from .projection import text
            def make(version,_expires):
                return dict(id="attachment:"+attachment["ref"]["id"],version=version,title=text(attachment["filename"],2000,single_line=True),
                    mime=attachment["mime"],bytes=read_grant["byte_size"],sha256=read_grant["sha256"],
                    sources=[deepcopy(intent["origin"])],
                    usage="deliverable",worldEffect="none",createdAtMs=self.clock(),expiresAtMs=expires)
            row=self._offer("attachment",attachment["ref"]["id"],dict(attachment=attachment,operationId=params["operationId"],grantExpires=expires),make)
            result=dict(attachment=attachment,publications=[dict(method="artifacts.offer",payload=row["offer"])])
        elif name=="operation.get":
            if not isinstance(params,dict) or set(params)!={"operationId"}:raise ServiceFailure("invalid")
            intent=self.journal.get("operation",identifier(params["operationId"]))
            if not intent:raise ServiceFailure("not-found")
            result=self.client.safe_receipt(self._reconcile(intent))
        elif name in PROPOSALS:
            if not isinstance(params,dict) or set(params)!={"params","expected"} or self.current_conversation is None:raise ServiceFailure("permission-denied")
            body=deepcopy(params["params"])
            if name=="triage.submit":
                for proposal in body.get("proposals",[]):
                    citations=[]
                    for reference in proposal.get("citations",[]):
                        if not isinstance(reference,dict) or set(reference)!={"inputId"}:raise ServiceFailure("permission-denied")
                        read=self.inputs.get(reference["inputId"])
                        if read is None:raise ServiceFailure("permission-denied")
                        citations.append(deepcopy(read["citation"]))
                    proposal["citations"]=citations
            result=self.client.safe_receipt(self._operation(operation_id,name,body,params["expected"]))
        else:raise ServiceFailure("unsupported-capability")
        return dict(kind="result",value=result)

    def host(self,kind,request):
        if self.client is None or request.get("bindingId")!=self.binding:raise ServiceFailure("scope-mismatch")
        if kind=="artifact":return self.artifact(request)
        if kind!="port":raise ServiceFailure("unsupported-capability")
        method=request["method"]
        if method=="originals.read":
            grant=request["payload"]["grant"];original=grant["original"]
            if request["payload"]["start"]!=0 or not original["id"].startswith("evidence:"):raise ServiceFailure("invalid")
            row=self.journal.get("original",original["id"][9:])
            if row is None or row["offer"]!=original:raise ServiceFailure("stale-version")
            if grant["route"]!="user":self.conversation(request["conversation"],[])
            meta=row["data"]["metadata"]
            # Never read more model codepoints than the UTF-16 grant permits.
            # ASCII/BMP or a whole short source uses the full bound; otherwise a
            # conservative prefix keeps every Unicode character complete.
            maximum=grant["maxChars"] if meta["utf16_count"]==meta["codepoint_count"] or meta["utf16_count"]<=grant["maxChars"] else max(1,grant["maxChars"]//2)
            value=self.client.read(row["data"]["evidence"]["ref"],for_model=grant["route"]!="user",maximum=maximum)
            if value["text_hash"]!=meta["normalized_text_hash"]:raise ServiceFailure("stale-version")
            if value["total_chars"]!=meta["codepoint_count"]:raise ServiceFailure("stale-version")
            text=value["text"];count=units(text);digest=hashlib.sha256(text.encode()).hexdigest()
            self.reads[grant["id"]]=dict(for_model=grant["route"]!="user",source=original["source"],utf16_count=count,sha256=digest,
              citation=dict(evidence=value["evidence"],text_hash=value["text_hash"],start=value["offset"],end=value["end"],quote_hash=digest))
            while len(self.reads)>128:del self.reads[next(iter(self.reads))]
            return dict(kind="original",chunk=dict(grantId=grant["id"],source=original["source"],start=0,end=count,totalChars=meta["utf16_count"],
              text=text,sha256=digest,truncated=count<meta["utf16_count"]))
        if method=="decisions.resolve":
            decision=request["payload"]["decision"];proof=request["payload"]["proof"]
            if decision["id"].startswith("action:"):return self.resolve_action(request)
            if not decision["id"].startswith("review:"):raise ServiceFailure("unsupported-capability")
            row=self.journal.get("review",decision["id"][7:])
            if not row or row["offer"]!=decision:raise ServiceFailure("stale-version")
            review=row["data"]["review"]
            if proof["optionKey"] not in [option["key"] for option in review["options"]]:raise ServiceFailure("invalid")
            self.conversation(request["conversation"],[])
            params=dict(case=review["ref"],option_key=proof["optionKey"],options_hash=review["options_hash"],choice_id="X"*32)
            receipt=self._operation(request["operationId"],"reviews.resolve",params,review_references(review),host_request=request)
            return self.operation_reply(request,receipt)
        if method=="operations.reconcile":
            intent=self.journal.get("operation",identifier(request["payload"]["operationId"]))
            if not intent or not intent["host"] or intent["host"]["requestHash"]!=request["payload"]["requestHash"]:raise ServiceFailure("not-found")
            return self.operation_reply(intent["host"],self._reconcile(intent))
        raise ServiceFailure("unsupported-capability")

    def resolve_action(self,request):
        decision=request["payload"]["decision"];proof=request["payload"]["proof"]
        row=self.journal.get("action",decision["id"][7:])
        if not row or row["offer"]!=decision:raise ServiceFailure("stale-version")
        self.conversation(request["conversation"],[])
        if proof["optionKey"]=="execute":
            data=row["data"];body=actions.backend_params(self,data["action"],data["params"])
            receipt=self._operation(request["operationId"],data["action"],body,data["expected"],host_request=request)
        elif proof["optionKey"]=="cancel":
            key=identifier(request["operationId"])
            intent=dict(semantic=sha(dict(cancel=decision["optionsHash"],host_hash=request["requestHash"])),
                backend=dict(operation_id="lca.local."+key,request_hash=request["requestHash"]),
                host={key:request[key] for key in ("operationId","requestHash")})
            saved=self.journal.update("operation",key,lambda old:old or {**intent,"settled":self.local_receipt(intent,"cancelled")})
            if saved["semantic"]!=intent["semantic"]:raise ServiceFailure("idempotency-conflict")
            receipt=self._reconcile(saved)
        else:raise ServiceFailure("invalid")
        return self.operation_reply(request,receipt)

    def operation_reply(self,request,receipt):
        reply=dict(kind="operation",operation=operation_receipt(self.binding,request,receipt,self.clock()))
        if receipt["status"]!="committed":return reply
        publications=[]
        try:
            # The grant belongs to this exact completed host choice/current turn.
            # Offer it immediately; never acquire another grant or repeat a write.
            if receipt.get("read_grant"):
                publications.extend(self.call("attachments.offer",dict(operationId=request["operationId"]),"choice-read")["value"]["publications"])
            if any(ref["kind"]=="export" for ref in receipt["result_refs"]):
                publications.extend(self.call("exports.offer",dict(operationId=request["operationId"]),"choice-read")["value"]["publications"])
        except (BackendFailure,ServiceFailure):pass # A missing/expired delivery never changes the committed receipt.
        try:
            refreshed=self.refresh(dict(kinds=["item","review","course"],page_size=10,page_token=None))
            publications.extend(refreshed["publications"])
            plans={ref["id"] for ref in [*receipt["result_refs"],*receipt["affected"]] if ref["kind"]=="plan"}
            if len(plans)==1:publications.extend(views.plan(self,self.client.invoke("planning.get",dict(id=next(iter(plans))))))
        except (BackendFailure,ServiceFailure):pass # Keep the recorded data time; callers can explicitly refresh.
        if publications:
            candidate={**reply,"publications":publications}
            if len(publications)<=32 and len(canonical(candidate).encode("utf-8"))<=524288:return candidate
        return reply

    def artifact(self,request):
        if request["method"]!="artifacts.read":raise ServiceFailure("unsupported-capability")
        grant=request["payload"]["grant"];offer=grant["offer"]
        family,_,identity=offer["id"].partition(":")
        if family not in {"export","attachment"}:raise ServiceFailure("unsupported-capability")
        row=self.journal.get(family,identity)
        if not row or row["offer"]!=offer:raise ServiceFailure("stale-version")
        offset=request["payload"]["offset"];maximum=min(262144,request["payload"]["maximumBytes"])
        if family=="export":
            reference=row["data"]["ref"]
            chunk=self.client.invoke("exports.content",dict(export=reference,sha256=offer["sha256"],offset=offset,max_bytes=maximum))
        else:
            intent=self.journal.get("operation",identifier(row["data"]["operationId"]))
            if not intent:raise ServiceFailure("not-found")
            read_grant=self._reconcile(intent).get("read_grant")
            if not read_grant:raise ServiceFailure("not-found")
            reference=row["data"]["attachment"]["ref"]
            if read_grant["object"]!=reference or read_grant["sha256"]!=offer["sha256"]:raise ServiceFailure("stale-version")
            chunk=self.client.invoke("attachments.read",dict(read_grant_id=read_grant["id"],offset=offset,max_bytes=maximum))
        data=base64.b64decode(chunk["base64"],validate=True)
        if chunk["object"]!=reference or chunk["offset"]!=offset or chunk["byte_size"]!=len(data) or chunk["sha256"]!=offer["sha256"]:raise ServiceFailure("integrity-mismatch")
        return dict(kind="chunk",chunk=dict(grantId=grant["id"],offerId=offer["id"],offset=offset,bytes=len(data),totalBytes=offer["bytes"],sha256=hashlib.sha256(data).hexdigest(),base64=chunk["base64"]))
