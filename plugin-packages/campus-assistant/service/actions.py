"""Finite local choice preparation. No backend writes or grants during preparation."""

from copy import deepcopy
from .protocol import ServiceFailure,canonical,sha
from .projection import entity_id,source,text


LABELS={"scans.start":"扫描所选校园来源","scans.cancel":"停止本连接的扫描关注","scans.renew":"延长本连接的扫描关注",
    "courses.set_scope":"修改课程范围","attachments.prepare_read":"读取已保存的附件提取件",
    "planning.inputs.apply":"采用规划输入","planning.accept":"接受这版计划","planning.discard":"放弃这版计划",
    "reviews.snooze":"稍后处理这项审核","exports.prepare":"生成本地校园文件"}
CHOICES={"courses.set_scope","attachments.prepare_read","planning.inputs.apply","planning.accept","planning.discard","reviews.snooze"}


def backend_params(app,name,params):
    result=deepcopy(params)
    if name in {"scans.cancel","scans.renew"}:
        if set(result)!={"operationId"}:raise ServiceFailure("invalid")
        lease=app.scan_lease(result["operationId"])
        return dict(job_id=lease["job_id"],lease_id=lease["id"])
    if any(key in result for key in ("choice_id","authorization_id","lease_id","presentation_id")):raise ServiceFailure("permission-denied")
    if name in CHOICES:result["choice_id"]="X"*32
    if name=="scans.start":result["authorization_id"]="X"*32
    return result


def prepare(app,params,operation_id):
    if not isinstance(params,dict) or set(params)!={"action","params","expected"}:raise ServiceFailure("invalid")
    name=params["action"]
    if name not in LABELS or name not in app.client.description["capabilities"]:raise ServiceFailure("unsupported-capability")
    key=sha(operation_id);semantic=sha(params)
    prior=app.journal.get("action",key)
    if prior and prior["data"]["semantic"]!=semantic:raise ServiceFailure("idempotency-conflict")
    # Closed backend schemas reject missing/extra fields before making a card.
    body=backend_params(app,name,params["params"])
    app.client.request(name,body,expected=params["expected"],operation_id="validate-only")
    details={}
    if name in {"scans.cancel","scans.renew"}:
        details["scan"]=app.scan_status(dict(operationId=params["params"]["operationId"],pageToken=None))
    else:
        for reference in params["expected"]:
            details[entity_id(reference)]=app._target(reference)
    data=dict(action=name,params=deepcopy(params["params"]),expected=deepcopy(params["expected"]),details=details,semantic=semantic)
    # All inputs, complete plan blocks, capacity warnings and changes are included
    # in the approved option. Oversized cards fail; nothing is silently truncated.
    def make(version,expires):
        decision=dict(id="action:"+key,version=version,
            source=source(app.binding,"action",key,version,sha(data)),title=LABELS[name],
            summary="请核对完整范围与版本。仅在此选择卡确认后执行。"+("只生成本地文件，不写入外部日历或待办。" if name=="exports.prepare" else ""),
            options=[dict(key="execute",label=LABELS[name],effect=text(canonical(data))),
                     dict(key="cancel",label="暂不执行",effect="撤下这次建议，不向后端发出该动作。")],
            expectedVersions=[dict(id=entity_id(ref),version=ref["version"]) for ref in params["expected"]],expiresAtMs=expires)
        return {**decision,"optionsHash":sha(decision)}
    row=app._offer("action",key,data,make)
    return dict(publications=[dict(method="decisions.publish",payload=row["offer"])])
