"""Application-facade client. No direct SQLite, raw table access or legacy facade.

This module runs ONLY in the independently configured trusted service process.
The DSH adapter never imports it and cannot call its private authorization path.
"""

from copy import deepcopy
from datetime import datetime,timedelta,timezone
import hashlib
import hmac
import json
import os
from pathlib import Path
import secrets

from student_hub.assistant import StudentHubAssistant
from student_hub.config import load_config,resolve_database_path
from student_hub.facade_contract import METHODS,PROTOCOL_VERSION,canonical_bytes,request_hash,validate_message
from student_hub.facade_transport import ApplicationConnection
from student_hub.privacy import DpapiAesGcmVault


class BackendFailure(Exception):
    def __init__(self,code):
        super().__init__(code)
        self.code=code


def identifier(value):
    return hashlib.sha256(canonical_bytes(value)).hexdigest()


def scope_conversation(value):
    # A new LCA revision/turn is a different backend read/choice scope. Neither
    # adapter nor model supplies a backend conversation revision number.
    return None if value is None else dict(id="lca."+identifier(value),revision=1)


class FacadeClient:
    def __init__(self,config_path,host):
        config_path=Path(config_path).resolve()
        config=load_config(config_path)
        values=host["config"]
        sources=json.loads(values["source-ids"])
        if not isinstance(sources,list) or len(sources)>64 or any(not isinstance(item,str) for item in sources) or len(set(sources))!=len(sources):
            raise BackendFailure("invalid_request")
        privacy_config=config.get("privacy",{})
        privacy=None
        if privacy_config.get("field_encryption_enabled",False):
            key_path=Path(privacy_config.get("key_path","var/evidence-key.dpapi"))
            if not key_path.is_absolute():key_path=config_path.parent.parent/key_path
            privacy=DpapiAesGcmVault(key_path,allow_create=False)
        runner=None
        if config.get("application",{}).get("scans",{}).get("enabled",False):
            from student_hub.facade_scan_runner import ScanRunner
            runner=ScanRunner(config_path)
        service=StudentHubAssistant.application(resolve_database_path(config,config_path),privacy=privacy,scan_runner=runner)
        self.client=dict(client_id="lca."+identifier([host["scope"]["owner"],host["bindingId"]]),
                         session_id=host["sessionId"],owner_scope="lca."+identifier(host["scope"]["owner"]))
        context=service.authority.open_context(self.client,config.get("application",{}).get("accounts",{}))
        self.key=os.urandom(32)
        self.connection=ApplicationConnection(service,context,host_key=self.key)
        self.binding=None;self.conversation=None;self.description=None
        try:
            description=self.invoke("describe",dict(protocol_versions=[PROTOCOL_VERSION]))
            if description["state"]!="ready":raise BackendFailure(description["state"])
            if description["instance_id"]!=values["backend-instance"] or description["dataset_epoch"]!=values["dataset-epoch"]:
                raise BackendFailure("identity_mismatch")
            if "evidence.describe" not in description["capabilities"]:raise BackendFailure("capability_unavailable")
            identity=dict(instance_id=description["instance_id"],dataset_epoch=description["dataset_epoch"],account_scope=values["account"])
            self.binding=self.invoke("bind",dict(identity=identity,client=self.client,source_ids=sources))
            self.description=description
        except Exception:
            self.close();raise

    def close(self):
        self.connection.close();self.key=None

    def _frame(self,value):
        reply=json.loads(self.connection.handle_bytes(canonical_bytes(value)))
        if "transport_error" in reply:raise BackendFailure(reply["transport_error"]["code"])
        return reply

    def _control(self,action,payload):
        control=dict(id=secrets.token_hex(16),action=action,payload=payload,
                     expires_at=(datetime.now(timezone.utc)+timedelta(seconds=55)).isoformat())
        reply=self._frame(dict(host_control=control,mac=hmac.new(self.key,canonical_bytes(control),hashlib.sha256).hexdigest()))
        if reply.get("host_control_result",{}).get("id")!=control["id"]:raise BackendFailure("invalid_request")
        return reply["host_control_result"]["result"]

    def set_conversation(self,value):
        conversation=scope_conversation(value)
        self._control("conversation",conversation)
        self.conversation=conversation

    def request(self,name,params,*,expected=None,operation_id=None):
        value=dict(protocol_version=PROTOCOL_VERSION,request_id=secrets.token_hex(16),method=name,
                   binding=deepcopy(self.binding) if name not in {"describe","bind"} else None,
                   operation=None,params=deepcopy(params))
        if METHODS[name]["effect"]!="read":
            if expected is None or operation_id is None:raise BackendFailure("invalid_request")
            value["operation"]=dict(id=operation_id,request_hash="0"*64,expected_versions=deepcopy(expected),conversation=deepcopy(self.conversation))
            value["operation"]["request_hash"]=request_hash(value)
        validate_message(value)
        return value

    def send(self,request):
        reply=self._frame(request)
        validate_message(reply,response=True)
        if not reply["ok"]:raise BackendFailure(reply["error"]["code"])
        return reply["result"]

    def invoke(self,name,params,**kwargs):
        return self.send(self.request(name,params,**kwargs))

    def authorize(self,request):
        # The outer service calls this ONLY while handling a verified main control,
        # never from a public named method or a model-provided boolean/token.
        name=request["method"]
        action="issue_read" if name=="evidence.read" else "issue_action"
        token=self._control(action,request)["authorization_id"]
        field="authorization_id" if name in {"evidence.read","scans.start"} else "presentation_id" if name=="reviews.presented" else "choice_id"
        result=deepcopy(request);result["params"][field]=token
        return result

    def read(self,reference,*,for_model,maximum):
        request=self.request("evidence.read",dict(evidence=reference,purpose="model_input" if for_model else "user_view",
            conversation=self.conversation if for_model else None,authorization_id="X"*32,offset=0,max_chars=maximum))
        return self.send(self.authorize(request))

    def safe_receipt(self,value):
        # Private leases/read handles/delivery grants never go to DSH or renderer.
        return {key:deepcopy(item) for key,item in value.items() if key not in {"lease","read_grant","delivery"}}
