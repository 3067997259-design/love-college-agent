"""Generate/check the finite plugin catalog against the explicitly selected backend source."""

from copy import deepcopy
import json
import os
from pathlib import Path
import sys

root=Path(__file__).resolve().parents[2]
backend=os.environ.get("LCA_TEST_STUDENT_HUB_ROOT")
if not backend:raise RuntimeError("explicit backend source checkout required")
sys.path[:0]=[str(root/"plugin-packages/campus-assistant"),str(Path(backend)/"src")]
from service.runtime import READS,PROPOSALS,METHODS
from service.actions import LABELS
from student_hub.facade_contract import METHODS as BACKEND,DEFS

def obj(properties):return dict(type="object",properties=properties,required=list(properties),additionalProperties=False)
identity=dict(type="string",minLength=1,maxLength=200)
methods={name:deepcopy(BACKEND[name]["params"]) for name in READS}
methods.update({name:obj(dict(params=deepcopy(BACKEND[name]["params"]),expected=dict(type="array",maxItems=128,items={"$ref":"#/$defs/EntityRef"}))) for name in PROPOSALS})
methods["refresh"]=deepcopy(methods["snapshot"])
methods["operation.get"]=obj(dict(operationId=identity))
methods["scan.status"]=obj(dict(operationId=identity,pageToken=dict(anyOf=[dict(type="null"),dict(type="string",maxLength=1000)])))
methods["exports.offer"]=obj(dict(operationId=identity))
methods["attachments.offer"]=obj(dict(operationId=identity))
choices=[]
for name in LABELS:
    params=deepcopy(BACKEND[name]["params"])
    for key in ("choice_id","authorization_id"):
        params["properties"].pop(key,None)
        if key in params["required"]:params["required"].remove(key)
    if name in {"scans.cancel","scans.renew"}:params=obj(dict(operationId=identity))
    choices.append(obj(dict(action={"const":name},params=params,expected=dict(type="array",maxItems=128,items={"$ref":"#/$defs/EntityRef"}))))
methods["action.prepare"]=dict(oneOf=choices)
definitions=deepcopy(DEFS)
definitions["Proposal"]["properties"]["citations"]["items"]=obj(dict(inputId=identity))
used=set()
def collect(value):
    if isinstance(value,list):
        for child in value:collect(child)
    if isinstance(value,dict):
        if "$ref" in value:
            name=value["$ref"].split("/")[-1]
            if name not in used:used.add(name);collect(definitions[name])
        for child in value.values():collect(child)
collect(methods)
contracts=dict(methods=methods,definitions={name:definitions[name] for name in sorted(used)},notes=[
    "Use page tokens explicitly; incomplete pages are not complete data. Refresh uses the same snapshot input.",
    "triage.submit citations are {inputId} from successful lca_extract_extension_source; user viewing is insufficient.",
    "action.prepare publishes an exact host choice and makes no backend change. Follow its main receipt by operation.get.",
    "After a plan decision call planning.get for the selected plan. It publishes full plan details and accepted focus blocks. Export and attachment offers import exact bytes through main, not this tool.",
    "refresh publishes read-only records and source health. Read every page and check publication receipts; a failed or incomplete publication is not an empty or current list.",
    "Never invent versions, dates, approval flags or completion. Uncertain writes query operation.get using the original operationId."])
capabilities=["tools","service.describe","service.read","originals.provide","decisions.publish","decisions.resolve","artifacts.publish","records.publish","schedules.publish","commands.handle"]
commands=[
    dict(id="campus-assistant.refresh",label="同步当前记录",effect="read"),
    dict(id="campus-assistant.scan.prepare",label="申请扫描更新",effect="proposal"),
]
views=dict(sheets=[dict(
    id="campus-assistant.sheet.main",
    tabLabel="学业",
    title="学业安排与教务记录",
    glyph="book",
    sections=[
        dict(kind="toolbar",showHealth=True,commandIds=["campus-assistant.refresh","campus-assistant.scan.prepare"]),
        dict(kind="decisions",heading="待你确认",emptyText="暂时没有需要你拍板的教务事项。"),
        dict(kind="schedules",heading="近期课表与安排",states=["proposed","confirmed"],emptyText="当前还没有同步过来的课表或安排。"),
        dict(kind="records",heading="课程与事项记录",layout="cards",emptyText="点上方「同步当前记录」，或让她在对话里帮你读取。"),
    ],
)])
manifest=dict(lca=2,id="campus-assistant",version="2.0.0",name="校园助手",uses=["tools","originals","decisions","artifacts","records","schedules","commands"],hostApi=dict(major=1,minimumMinor=1),
    dsh=dict(directory="adapter",package="lca-campus-assistant",engine="0.2.2-rc.1"),service=dict(protocol="stdio-v1",connectionKey="connection",permissions=["read","write"],methods=METHODS),
    capabilities=dict(required=capabilities,optional=[]),commands=commands,views=views,dependencies=[],exclusiveSlots=[],dataSchemaVersion=1,
    configSchema=[dict(key=key,label=label,type="string",required=True,secret=key=="connection",maxLength=4096 if key=="source-ids" else 200)
        for key,label in [("connection","本机独立服务连接"),("account","校园账户作用域"),("source-ids","所选来源 ID 的 JSON 数组"),("backend-instance","后端实例"),("dataset-epoch","数据集世代")]])
package=root/"plugin-packages/campus-assistant"
for path,value in [(package/"lca.json",manifest),(package/"adapter/contracts.json",contracts)]:
    encoded=json.dumps(value,ensure_ascii=False,indent=2)+"\n"
    if "--check" in sys.argv:
        if path.read_text(encoding="utf-8")!=encoded:raise RuntimeError("campus contract drift")
    else:path.write_text(encoded,encoding="utf-8")
print("campus contracts checked" if "--check" in sys.argv else "campus contracts generated")
