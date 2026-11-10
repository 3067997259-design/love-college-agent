"""Bounded, authenticated LCA local-service frames. No credentials in replies."""

from datetime import datetime,timezone
import hashlib
import hmac
import json
import os
import sys


MAX_FRAME=1048576
MAX_VALUE=524288


class ServiceFailure(Exception):
    pass


def canonical(value):
    # LCA canonical JSON sorts property names by UTF-16 units, like JavaScript.
    if value is None or type(value) in (str,int,bool):
        if type(value) is int and abs(value)>9007199254740991:raise ServiceFailure("invalid")
        return json.dumps(value,ensure_ascii=False,separators=(",",":"),allow_nan=False)
    if isinstance(value,list):return "["+",".join(canonical(item) for item in value)+"]"
    if isinstance(value,dict):
        return "{"+",".join(canonical(key)+":"+canonical(value[key]) for key in sorted(value,key=lambda key:key.encode("utf-16-be")))+"}"
    raise ServiceFailure("invalid")


def sha(value):
    return hashlib.sha256(canonical(value).encode()).hexdigest()


def _pairs(items):
    result={}
    for key,value in items:
        if key in result or key in {"__proto__","prototype","constructor"}:raise ServiceFailure("invalid")
        result[key]=value
    return result


def _limits(value,depth=0,budget=None):
    budget=budget or [0]
    budget[0]+=1
    if budget[0]>32000 or depth>24:raise ServiceFailure("invalid")
    if value is None or type(value) in (bool,int):return
    if type(value) is str:
        if len(value.encode("utf-16-le"))//2>131072:raise ServiceFailure("invalid")
        return
    if type(value) is list:
        if len(value)>2000:raise ServiceFailure("invalid")
        for item in value:_limits(item,depth+1,budget)
        return
    if type(value) is dict:
        if len(value)>128 or any(type(key) is not str or len(key)>160 for key in value):raise ServiceFailure("invalid")
        for item in value.values():_limits(item,depth+1,budget)
        return
    raise ServiceFailure("invalid")


def value_bound(value):
    _limits(value)
    if len(canonical(value).encode())>MAX_VALUE:raise ServiceFailure("invalid")
    return value


def error_code(error):
    code=str(error)
    mapping={"invalid_request":"invalid","invalid_reference":"invalid","unsupported_protocol":"unsupported-version","capability_unavailable":"unsupported-capability",
      "identity_mismatch":"scope-mismatch","dataset_changed":"scope-mismatch","dataset_verification_required":"unavailable",
      "binding_expired":"lease-revoked","scope_denied":"permission-denied","source_retired":"source-retired",
      "privacy_unavailable":"privacy-unavailable","cursor_expired":"stale-version","stale_version":"stale-version",
      "operation_conflict":"idempotency-conflict","operation_not_found":"not-found","choice_required":"not-presented",
      "choice_expired":"expired","choice_mismatch":"permission-denied","conversation_retired":"stale-conversation",
      "not_found":"not-found","content_changed":"stale-version","limit_exceeded":"quota-exhausted",
      "plan_stale":"stale-version","planning_unresolved":"conflict","not_owner":"permission-denied","lease_expired":"expired",
      "unsupported_media":"unsupported-capability","outcome_unknown":"outcome-unknown"}
    direct={"invalid","unsupported-version","unsupported-capability","scope-mismatch","stale-generation","stale-conversation",
      "stale-version","lease-revoked","expired","inactive","busy","conflict","integrity-mismatch","permission-denied",
      "source-retired","privacy-unavailable","not-presented","idempotency-conflict","not-found","cancelled","timeout","unavailable","outcome-unknown","quota-exhausted"}
    return mapping.get(code,code if code in direct else "unavailable")


class LocalConnection:
    def __init__(self,key,application,clock=None):
        if not isinstance(key,bytes) or len(key)!=32:raise ServiceFailure("permission-denied")
        self.key=key;self.application=application
        self.clock=clock or (lambda:int(datetime.now(timezone.utc).timestamp()*1000))
        self.used={};self.opened=False

    def handle(self,raw):
        if len(raw)>MAX_FRAME:raise ServiceFailure("invalid")
        value=json.loads(raw.decode("utf-8"),object_pairs_hook=_pairs)
        _limits(value)
        if canonical(value).encode()!=raw or type(value) is not dict:raise ServiceFailure("invalid")
        identity=value.get("id")
        if not isinstance(identity,str) or not 1<=len(identity)<=200:raise ServiceFailure("invalid")
        kind=value.get("kind")
        reply_kind="service"
        try:
            if kind=="control":
                if set(value)!={"kind","id","expiresAtMs","control","mac"}:raise ServiceFailure("invalid")
                body={key:item for key,item in value.items() if key!="mac"}
                expected=hmac.new(self.key,canonical(body).encode(),hashlib.sha256).hexdigest()
                if not isinstance(value["mac"],str) or not hmac.compare_digest(expected,value["mac"]):raise ServiceFailure("permission-denied")
                now=self.clock();self.used={key:expiry for key,expiry in self.used.items() if expiry>now}
                if type(value["expiresAtMs"]) is not int or not now<value["expiresAtMs"]<=now+60000 or identity in self.used:raise ServiceFailure("expired")
                if len(self.used)>=256:raise ServiceFailure("busy")
                self.used[identity]=value["expiresAtMs"]
                control=value["control"]
                if type(control) is not dict:raise ServiceFailure("invalid")
                action=control.get("kind")
                if action=="open":
                    if self.opened or set(control)!={"kind","bindingId","scope","config","sessionId"}:raise ServiceFailure("invalid")
                    reply=self.application.open(control);self.opened=True
                elif not self.opened:raise ServiceFailure("inactive")
                elif action=="conversation":
                    if set(control) not in ({"kind","conversation"},{"kind","conversation","inputs"}):raise ServiceFailure("invalid")
                    self.application.conversation(control["conversation"],control.get("inputs",[]))
                    return dict(kind="ack",id=identity)
                elif action in {"port","artifact"}:
                    if set(control)!={"kind","request"}:raise ServiceFailure("invalid")
                    reply_kind=action
                    reply=self.application.host(action,control["request"])
                else:raise ServiceFailure("unsupported-capability")
            elif kind=="call":
                if not self.opened:raise ServiceFailure("inactive")
                if set(value)!={"kind","id","operationId","name","input"}:raise ServiceFailure("invalid")
                reply=self.application.call(value["name"],value_bound(value["input"]),value["operationId"])
                if reply.get("kind")=="result":value_bound(reply["value"])
            else:raise ServiceFailure("invalid")
            result=dict(kind=reply_kind,id=identity,reply=reply)
            if len(canonical(result).encode())>MAX_FRAME:raise ServiceFailure("invalid")
            return result
        except Exception as error:
            return dict(kind=reply_kind,id=identity,reply=dict(kind="error",error=error_code(error)))

    def serve(self,input_stream,output_stream):
        try:
            while True:
                raw=input_stream.readline(MAX_FRAME+2)
                if not raw:return
                if not raw.endswith(b"\n") or len(raw)>MAX_FRAME+1:return
                try:reply=self.handle(raw[:-1])
                except Exception:return
                output_stream.write(canonical(reply).encode()+b"\n");output_stream.flush()
        finally:
            self.key=None;self.used.clear();self.application.close()


def serve(application):
    key=bytes.fromhex(os.environ.pop("LCA_SERVICE_CONTROL_KEY",""))
    LocalConnection(key,application).serve(sys.stdin.buffer,sys.stdout.buffer)
