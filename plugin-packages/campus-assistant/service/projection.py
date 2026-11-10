"""Pure domain-to-bridge mapping. Full values or explicit limits; never truncation."""

from copy import deepcopy
from datetime import datetime
from .protocol import ServiceFailure,canonical,sha


def units(value):return len(value.encode("utf-16-le"))//2


def text(value,maximum=32000,*,single_line=False):
    if not isinstance(value,str) or not value or units(value)>maximum:raise ServiceFailure("quota-exhausted")
    if single_line and any(ord(character)<32 or ord(character)==127 for character in value):raise ServiceFailure("invalid")
    return value


def entity_id(reference):
    return reference["kind"]+":"+reference["id"]


def source(binding,kind,identity,version,content_hash):
    return dict(bindingId=binding,id=kind+":"+identity,version=version,sha256=content_hash)


def evidence_original(binding,evidence,metadata,version,expires):
    if evidence["ref"]!=metadata["evidence"]:raise ServiceFailure("stale-version")
    return dict(id="evidence:"+evidence["ref"]["id"],
      source=source(binding,"evidence",evidence["ref"]["id"],version,metadata["normalized_text_hash"]),
      title=text(evidence["title"] or "校园原文",single_line=True),mediaType="text/plain",
      totalChars=metadata["utf16_count"],expiresAtMs=expires)


def review_references(review):
    rows=[deepcopy(review["ref"])]
    rows.extend(dict(kind="evidence",id=e["id"],version=e["version"]) for e in review["evidence"])
    rows.extend(deepcopy(target) for option in review["options"] for effect in option["effects"] for target in effect["targets"])
    result={}
    for reference in rows:
        if reference["kind"]=="review" and reference["id"]==review["ref"]["id"]:reference=deepcopy(review["ref"])
        key=entity_id(reference)
        if key in result and result[key]!=reference:raise ServiceFailure("stale-version")
        result[key]=reference
    if len(result)>128:raise ServiceFailure("quota-exhausted")
    return list(result.values())


def review_decision(binding,review,details,version,expires):
    if review["status"] not in {"open","asked","snoozed"}:raise ServiceFailure("stale-version")
    if not 1<=len(review["options"])<=20:raise ServiceFailure("quota-exhausted")
    references=review_references(review)
    # A target description is included in the approved option. For a revision this
    # contains the full before/after fields; a small generic label is not enough.
    options=[]
    for option in review["options"]:
        effects=[]
        for effect in option["effects"]:
            targets=[]
            for target in effect["targets"]:
                key=entity_id(target)
                if target["kind"]!="review" and key not in details:raise ServiceFailure("not-found")
                targets.append(dict(ref=target,detail=details.get(key)))
            effects.append(dict(effect=effect["effect"],targets=targets))
        options.append(dict(key=option["key"],label=text(option["label"],8000),effect=text(canonical(effects))))
    document=dict(id="review:"+review["ref"]["id"],version=version,
        source=source(binding,"review",review["ref"]["id"],version,sha(dict(review=review,details=details))),
        title=text(review["title"],single_line=True),summary=text(review["prompt"]),options=options,
        expectedVersions=[dict(id=entity_id(ref),version=ref["version"]) for ref in references],expiresAtMs=expires)
    return {**document,"optionsHash":sha(document)}


def operation_receipt(binding,request,receipt,at_ms):
    outcome=receipt["status"]
    # The bridge outcome vocabulary is checked by its owner before publication.
    from .protocol import error_code
    return dict(operationId=request["operationId"],requestHash=request["requestHash"],bindingId=binding,
      outcome=outcome,effect="confirmed" if receipt["status"]=="committed" else "possible" if receipt["status"]=="outcome_unknown" else "none",
      error=error_code(Exception(receipt["error_code"])) if receipt["error_code"] else None,
      atMs=int(datetime.fromisoformat(receipt["recorded_at"].replace("Z","+00:00")).timestamp()*1000) if receipt.get("recorded_at") else at_ms,
      externalReceiptId=receipt["operation_id"],versions=[dict(id=entity_id(ref),version=ref["version"]) for ref in receipt["affected"]])


def export_offer(origin,export,version,expires):
    if export["state"] not in {"ready","stale"} or not export["sha256"] or not export["byte_size"]:raise ServiceFailure("unavailable")
    # Main already recorded this exact choice source. The full backend export
    # source_versions remain in exports.get and the adapter's immutable mapping.
    return dict(id="export:"+export["ref"]["id"],version=version,
        title="校园日历（本地 ICS）" if export["mime"]=="text/calendar" else "校园事项（本地 Markdown）",
        mime=export["mime"],bytes=export["byte_size"],sha256=export["sha256"],
        sources=[deepcopy(origin)],
        usage="deliverable",worldEffect="none",createdAtMs=int(datetime.fromisoformat(export["created_at"].replace("Z","+00:00")).timestamp()*1000),expiresAtMs=expires)
