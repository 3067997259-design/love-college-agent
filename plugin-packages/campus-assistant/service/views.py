"""Read-only book projections. Calendar facts stay in Student Hub; no inferred dates."""

from datetime import datetime
from .projection import text,source
from .protocol import ServiceFailure,canonical,sha


STATES={"proposed":"待确认","active":"进行中","completed":"已完成","cancelled":"已取消","ignored":"已忽略",
 "replaced":"已被替换","unresolved":"待澄清","accepted":"已接受","rejected":"已拒绝","superseded":"已被替换",
 "expired":"已过期","open":"待你决定","asked":"已展示待决定","snoozed":"已暂缓","discarded":"已作废","stale":"需要重新核对",
 "unreviewed":"尚未整理","reviewed":"已整理","needs_attachment":"需要附件","retired":"来源已退役",
 "discovered":"已发现，未启用","archived":"已归档","success":"读取成功","partial":"部分读取失败","disabled":"未启用",
 "never_scanned":"尚未扫描","auth_required":"需要登录","source_unavailable":"来源不可用","parser_drift":"来源格式发生变化","failed":"读取失败"}
KINDS={"deadline":"截止事项","event":"活动","task":"任务","announcement":"通知"}
OPERATIONS={"create":"新增","update":"更新","reschedule":"改期","cancel":"取消","complete":"完成","reopen":"重新开启","ignore":"忽略","replace":"替换"}
REASONS={"capacity":"可用时间不足","deadline":"截止前排不下","desired_finish":"期望完成前排不下","unresolved_date":"日期尚未明确"}


def timestamp(value):return int(datetime.fromisoformat(value.replace("Z","+00:00")).timestamp()*1000)
def shown(value):return "未提供" if value is None else str(value)
def field(label,value):return dict(label=label,value=text(shown(value)))


def temporal(value):
    if value is None:return "未提供日期"
    if value["kind"]=="date":return value["value"]+"（仅日期）"
    if value["kind"]=="instant":return value["value"]
    reasons={"missing_timezone":"缺少时区","ambiguous":"存在歧义","invalid_source_date":"来源日期无效"}
    return "尚未明确："+value["source_text"]+"；"+reasons[value["reason"]]


def content_fields(content,prefix=""):
    if content is None:return [field(prefix+"安排","没有已生效内容")]
    labels={"busy":"占用时间","available":"明确可用时间","advisory":"仅供参考","availability_change":"可用时间变更"}
    return [field(prefix+name,value) for name,value in [
        ("标题",content["title"]),("类型",KINDS[content["item_type"]]),("课程",content["course"]),
        ("截止",temporal(content["deadline"])),("期望完成",temporal(content["desired_finish"])),
        ("开始",temporal(content["event_start"])),("结束",temporal(content["event_end"])),
        ("时区",content["timezone"]),("地点",content["location"]),("全天","是" if content["all_day"] else "否"),
        ("日历用途",labels[content["calendar_role"]]),("硬性截止","是" if content["hard_deadline"] else "否"),
        ("估时","未知" if content["estimated_minutes"] is None else str(content["estimated_minutes"])+" 分钟"),
        ("优先级",content["priority"]),("最早开始",content["not_before"]),
        ("计划开始",content["planned_start"]),("计划结束",content["planned_end"])]]


def record(app,identity,value,title,category,state,fields,original_ids=()):
    identity="record."+sha(identity)
    display=dict(title=text(title or "校园记录",single_line=True),category=category,
        status=dict(label=STATES.get(state,state),tone="attention" if state in {"partial","failed","unresolved","proposed","stale","overdue","auth_required"} else "muted" if state in {"cancelled","discarded","retired","ignored"} else "neutral"),
        fields=fields,originalIds=list(original_ids))
    if len(fields)>64:raise ServiceFailure("quota-exhausted")
    row=app._offer("record-view",identity,dict(value=value,display=display),lambda version,_expires:dict(id=identity,version=version,
        source=source(app.binding,"view",identity,version,sha(dict(value=value,display=display))),**display))
    return row["offer"]


def project(app,kind,value):
    ref=value.get("ref") or dict(kind="source",id=value["source_id"],version=value["version"])
    identity=kind+":"+ref["id"]
    if kind=="source":
        return [record(app,identity,value,value["label"],"来源健康",value["status"],[field("最后成功",value["last_success_at"]),
            field("最近观察",value["observed_at"]),field("数据状态","陈旧" if value["stale"] else "当前观察"),field("失败类别",value["error_code"])])]
    if kind=="course":return [record(app,identity,value,value["title"],"课程","已启用" if value["status"]=="active" else value["status"],[])]
    if kind=="evidence":return [record(app,identity,value,value["title"],"资料",value["state"],[field("来源时间",temporal(value["occurred_at"])),
        field("收集时间",value["captured_at"]),field("原文","可在资料入口查看" if value["content_available"] else "当前不可读"),
        field("附件","存在附件" if value["attachments_available"] else "未提供附件")])]
    if kind=="review":return [record(app,identity,value,value["title"],"审核记录",value["status"],
        [field("说明",value["prompt"]),field("已选选项",next((option["label"] for option in value["options"] if option["key"]==value["selected_option"]),None)),
         field("来源记录的展示时间",value["asked_at"]),field("暂缓至",value["snoozed_until"]),field("处理时间",value["resolved_at"])])]
    if kind=="item":
        content=value["accepted"];fallback=next((revision["after"] for revision in value["proposed"] if revision["after"]),None)
        title=(content or fallback or {}).get("title","尚未明确的校园事项")
        rows=[record(app,identity,value,title,KINDS[(content or fallback)["item_type"]] if content or fallback else "事项",value["business_status"],
            [field("审核",STATES.get(value["review_status"],value["review_status"])),field("逾期","尚不能判断" if value["overdue"] is None else "已逾期" if value["overdue"] else "未逾期")]+content_fields(content,"生效："))]
        for revision in value["proposed"]:
            rows.append(record(app,"revision:"+revision["ref"]["id"],revision,title,"变更："+OPERATIONS[revision["operation"]],revision["state"],
                content_fields(revision["before"],"原：")+content_fields(revision["after"],"新：")))
        return rows
    if kind=="plan":
        state=value["state"];capacity=value["capacity"]
        rows=[record(app,identity,value,"学习安排","计划",state,[field("范围",value["window"]["start"]+" — "+value["window"]["end"]),field("时区",value["window"]["timezone"]),
            *[field(label,str(capacity[key])+" 分钟") for key,label in [("explicit_minutes","明确可用"),("busy_minutes","已有占用"),("buffer_minutes","预留缓冲"),("usable_minutes","实际可排"),("scheduled_minutes","已排学习"),("break_minutes","休息")]],
            field("未排完的事项数",len(value["unscheduled"])),field("接受时间",value["accepted_at"])])]
        for block in value["blocks"]:
            rows.append(record(app,identity+":block:"+block["id"],dict(block=block,plan=value["ref"],state=state),block["title"],"学习时段",state,
                [field("安排",block["start"]+" — "+block["end"]),field("时区",value["window"]["timezone"]),field("学习时长",str(block["minutes"])+" 分钟"),
                 field("估时来源","采用了假设" if block["estimate_assumed"] else "已明确估时"),field("截止",temporal(block["deadline"])),field("期望完成",temporal(block["desired_finish"]))]))
        for index,gap in enumerate(value["unscheduled"]):
            # A stale plan still owns its full gaps. Never substitute a newer
            # item's title, and never drop the plan because its old ref retired.
            item=app.journal.get("record-version",sha(gap["item"]))
            if item is None:
                try:item=app._target(gap["item"])
                except Exception:item=None
            content=item.get("accepted") if item else None
            title=content["title"] if content else "未排完事项（该版本标题未缓存）"
            rows.append(record(app,identity+":gap:"+str(index),dict(gap=gap,plan=value["ref"],title=title),title,"计划缺口","unresolved",
                [field("还需",str(gap["remaining_minutes"])+" 分钟"),field("原因",REASONS[gap["reason"]]),
                 field("事项引用",gap["item"]["id"]),field("事项版本",gap["item"]["version"])]))
        for name,label in [("assumptions","计划假设"),("warnings","计划提醒")]:
            for index,message in enumerate(value[name]):rows.append(record(app,identity+":"+name+":"+str(index),dict(message=message,plan=value["ref"]),label,label,"unresolved",[field("说明",message)]))
        return rows
    raise ServiceFailure("unsupported-capability")


def pages(app,identity,title,items,*,seed,previous,as_of,complete,health,summary):
    chunks=[[]]
    for item in items:
        if len(canonical(item).encode("utf-8"))>240000:raise ServiceFailure("quota-exhausted")
        if len(chunks[-1])>=128 or len(canonical([*chunks[-1],item]).encode("utf-8"))>240000:chunks.append([])
        chunks[-1].append(item)
    result=[]
    for index,chunk in enumerate(chunks):
        cursor="page."+sha(dict(seed=seed,index=index))
        result.append(dict(method="records.publish",payload=dict(id=identity,title=title,cursor=cursor,previousCursor=previous,asOfMs=as_of,
            complete=complete and index==len(chunks)-1,health=health,summary=summary,items=chunk,tombstones=[])))
        previous=cursor
    return result


def refresh(app,params,page):
    kinds=sorted(set(params["kinds"]));collection="campus."+".".join(kinds)
    previous=app.journal.get("view-page",sha(params["page_token"])) if params["page_token"] else None
    if params["page_token"] and (not previous or previous["collection"]!=collection or previous["snapshot"]!=page["snapshot_cursor"]):raise ServiceFailure("stale-version")
    health="partial" if any(source["stale"] or source["status"] not in {"success","disabled"} for source in page["source_health"]) else "ready"
    items=[]
    for entry in page["records"]:
        if entry["kind"]!="tombstone":items.extend(project(app,entry["kind"],entry["value"]))
    seed=dict(snapshot=page["snapshot_cursor"],page=params["page_token"])
    result=pages(app,collection,"校园记录",items,seed=seed,previous=previous["cursor"] if previous else None,as_of=timestamp(page["as_of"]),
        complete=page["complete"],health=health,summary="所选范围："+"、".join(dict(item="事项",review="审核",evidence="资料",source="来源",course="课程",plan="计划")[kind] for kind in kinds)+"。生效安排与待决定变更分别显示。")
    if page["next_page"]:app.journal.update("view-page",sha(page["next_page"]),lambda _old:dict(collection=collection,snapshot=page["snapshot_cursor"],cursor=result[-1]["payload"]["cursor"]))
    if "source" not in kinds:
        sources=[row for value in page["source_health"] for row in project(app,"source",value)]
        result.extend(pages(app,"campus.sources","校园来源",sources,seed=seed,previous=None,as_of=timestamp(page["as_of"]),complete=True,health=health,
            summary="来源失败或陈旧不表示没有事项；这里保留各来源最后一次成功时间。"))
    return result


def plan(app,value):
    records=project(app,"plan",value);now=app.clock();seed=dict(plan=value["ref"],at=now)
    result=pages(app,"campus.plan","学习安排",records,seed=seed,previous=None,as_of=now,complete=True,
        health="partial" if value["state"]=="stale" else "ready",summary="所有学习时段、未排完的工作和估时假设。接受计划不改动事项的原始截止。")
    # One explicitly selected plan supplies the focus links. Ordinary records do
    # not need fabricated clock times, nor do they become another task database.
    items=[]
    for block in value["blocks"]:
        state={"proposed":"proposed","accepted":"confirmed","discarded":"cancelled","stale":"superseded"}[value["state"]]
        data=dict(plan=value["ref"],block=block,state=state)
        row=app._offer("schedule-view",value["ref"]["id"]+":"+block["id"],data,
            lambda version,_expires,b=block,d=data:dict(id="block."+sha([value["ref"]["id"],b["id"]]),version=version,
                source=source(app.binding,"plan-block",sha([value["ref"]["id"],b["id"]]),version,sha(d)),title=text(b["title"],single_line=True),
                kind="block",state=state,time=dict(kind="interval",startsAtMs=timestamp(b["start"]),endsAtMs=timestamp(b["end"]),timeZone=value["window"]["timezone"]),
                location=None,replaces=None,planId=value["ref"]["id"],blockId=b["id"]))
        items.append(row["offer"])
    if len(items)>256:raise ServiceFailure("quota-exhausted")
    result.append(dict(method="schedules.publish",payload=dict(cursor="plan."+sha(seed),asOfMs=now,sourceHealth="stale" if value["state"]=="stale" else "ready",
        window=dict(startsAtMs=timestamp(value["window"]["start"]),endsAtMs=timestamp(value["window"]["end"])),previousCursor=None,complete=True,items=items,tombstones=[])))
    return result
