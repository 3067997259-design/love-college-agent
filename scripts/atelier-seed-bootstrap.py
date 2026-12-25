"""Idempotent first-boot seed bootstrapper for LCA's bundled Atelier runtime.

Initializes a fresh user-owned ATELIER_V2_HOME with per-user Windows DPAPI keys,
imports the sanitized V3 4-layer workflow draft, watercolor skill, zero-key
logical provider/model/preset slots, and approved Layer 2/3 semantic assets
(Taozi, Qingxi, Library across `local` and `demo` worlds), then publishes an
out-of-the-box local `visual-snapshot/2` + `lca.scene/1` release (`world_adopted`).
"""
from __future__ import annotations

import argparse
import base64
import json
import os
from pathlib import Path
import sqlite3
import sys


def _is_already_seeded(home: Path, v3_flow_id: str) -> bool:
    db_path = home / "atelier.sqlite"
    ws_path = home / "workspace.json"
    marker = home / "edition.p07"
    if not (db_path.is_file() and ws_path.is_file() and marker.is_file()):
        return False
    try:
        uri = db_path.as_uri() + "?mode=ro"
        with sqlite3.connect(uri, uri=True, timeout=3) as db:
            row = db.execute("SELECT 1 FROM drafts WHERE id=? LIMIT 1", (v3_flow_id,)).fetchone()
            rel = db.execute("SELECT count(*) FROM releases").fetchone()
            return bool(row) and bool(rel and rel[0] >= 2)
    except sqlite3.Error:
        return False


def bootstrap_home(product_v2_dir: Path, home: Path, seed_dir: Path) -> dict:
    sys.path.insert(0, str(product_v2_dir))
    os.environ["ATELIER_V2_HOME"] = str(home)

    manifest_path = seed_dir / "seed-manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    v3_flow_id = manifest["v3Flow"]["id"]

    if _is_already_seeded(home, v3_flow_id):
        return {"ok": True, "seeded": False, "alreadyBootstrapped": True, "home": str(home)}

    import atelier as launcher  # noqa: E402
    from atelier2.identity import Exclusive, Identity  # noqa: E402
    from atelier2.studio import Studio  # noqa: E402

    prepared_home = launcher._prepare_home()
    with Exclusive(prepared_home):
        if _is_already_seeded(prepared_home, v3_flow_id):
            return {"ok": True, "seeded": False, "alreadyBootstrapped": True, "home": str(prepared_home)}

        identity = Identity(prepared_home)
        studio = Studio(prepared_home, identity.stamp)
        try:
            # 1. Import zero-secret watercolor skill(s)
            for sk in manifest.get("skills", []):
                studio.providers.change({
                    "kind": "skill",
                    "id": sk["id"],
                    "name": sk["name"],
                    "enabled": True,
                    "content": sk["content"],
                })

            # 2. Import disabled, zero-key placeholder connections (standard official endpoints, direct mode)
            conn_revs: dict[str, int] = {}
            for conn in manifest.get("placeholderConnections", []):
                saved_conn = studio.providers.change({
                    "kind": "connection",
                    "id": conn["id"],
                    "name": conn["name"],
                    "protocol": conn["protocol"],
                    "base": conn["base"],
                    "enabled": False,
                    "proxyMode": "direct",
                    "proxyPort": 0,
                })
                conn_revs[conn["id"]] = int(saved_conn["rev"])

            # 3. Import logical model declarations & presets referenced by V3 graph
            for mdl in manifest.get("models", []):
                cid = mdl["connection"]
                payload = {
                    "kind": "model",
                    "id": mdl["id"],
                    "name": mdl["name"],
                    "connection": cid,
                    "connectionRev": conn_revs[cid],
                    "modelId": mdl["modelId"],
                    "capability": mdl["capability"],
                    "builtin": False,
                    "enabled": True,
                }
                if mdl.get("max_refs") is not None:
                    payload["max_refs"] = int(mdl["max_refs"])
                if mdl.get("sizes"):
                    payload["sizes"] = [s for s in mdl["sizes"] if s]
                if mdl.get("qualities"):
                    payload["qualities"] = [q for q in mdl["qualities"] if q]
                if mdl.get("aspect_ratios"):
                    payload["aspect_ratios"] = [a for a in mdl["aspect_ratios"] if a]
                if mdl.get("image_sizes"):
                    payload["image_sizes"] = [s for s in mdl["image_sizes"] if s]
                if mdl.get("notes"):
                    payload["notes"] = mdl["notes"]
                if mdl.get("context"):
                    payload["context"] = int(mdl["context"])
                studio.providers.change(payload)

            for pre in manifest.get("presets", []):
                p_payload = {
                    "kind": "preset",
                    "id": pre["id"],
                    "name": pre["name"],
                    "model": pre["model"],
                    "enabled": True,
                }
                for opt_k in ("size", "quality", "aspect_ratio", "image_size", "prefix", "purpose"):
                    if pre.get(opt_k):
                        p_payload[opt_k] = pre[opt_k]
                studio.providers.change(p_payload)

            # 4. Import all approved reference materials once
            materials_payload = []
            for mat in manifest.get("materials", []):
                raw_bytes = (seed_dir / mat["file"]).read_bytes()
                materials_payload.append({
                    "id": mat["id"],
                    "label": mat["label"],
                    "purpose": mat["purpose"],
                    "data": base64.b64encode(raw_bytes).decode("ascii"),
                })

            worlds = manifest.get("worlds", [])
            for idx, w_pack in enumerate(worlds):
                studio.semantic.import_pack({
                    "world_id": w_pack["world_id"],
                    "materials": materials_payload if idx == 0 else [],
                    "entities": w_pack["entities"],
                    "bindings": w_pack["bindings"],
                })

            # 5. Stage the V3 4-layer external workflow draft ready in Studio
            v3 = manifest["v3Flow"]
            with studio.db.tx(False) as rtx:
                exists_v3 = rtx.execute("SELECT rev FROM drafts WHERE id=?", (v3["id"],)).fetchone()
            if not exists_v3:
                studio.db.new({
                    "id": v3["id"],
                    "name": v3["name"],
                    "graph": v3["graph"],
                })

            # 6. Upgrade scene_local's 4 semantic nodes to V3's adaptive 4-layer config and publish local V2
            local_doc = studio.db.flow("scene_local")
            local_graph = json.loads(json.dumps(local_doc["graph"]))
            for node in local_graph.get("nodes", []):
                ntype = node.get("type")
                ndata = node.setdefault("data", {})
                if ntype == "atelier.local.SceneInput":
                    ndata["defaultWorld"] = "local"
                elif ntype == "atelier.local.IdentityResolve":
                    ndata["matchObjectsInText"] = True
                    ndata["strictBranch"] = False
                elif ntype == "atelier.local.AssetRetrieve":
                    ndata["characterSlots"] = "adaptive"
                    ndata["missingActor"] = "describe"
                    ndata["missingPlace"] = "describe"
                    ndata["missingClose"] = "fallback_wide"
                elif ntype == "atelier.local.AssetCompose":
                    ndata["maxRefs"] = 10
                    ndata["cameraPreset"] = "auto"
                    ndata["topologyGuard"] = "auto"
                    ndata["projectVisualSpec"] = True
                    ndata["projectAssetPrompt"] = True
            saved_local = studio.db.save({
                "flow": "scene_local",
                "name": local_doc["name"],
                "rev": local_doc["rev"],
                "graph": local_graph,
            })

            scope_approval = {
                "scopeMode": "world_adopted",
                "worlds": sorted({w["world_id"] for w in worlds} | {"local", "demo"}),
                "branches": ["*"],
            }
            plan = studio.plan({
                "flow": "scene_local",
                "rev": saved_local["rev"],
                "scopeApproval": scope_approval,
            })
            published = studio.publish({
                "flow": "scene_local",
                "rev": saved_local["rev"],
                "epoch": plan["epoch"],
                "approval": plan["approval"],
                "scopeApproval": scope_approval,
            })
            caps = studio.capabilities()
            return {
                "ok": True,
                "seeded": True,
                "home": str(prepared_home),
                "release": published.get("active"),
                "epoch": published.get("epoch"),
                "capabilities": caps,
            }
        finally:
            studio.close()


def main() -> int:
    parser = argparse.ArgumentParser(description="Bootstrap LCA bundled Atelier home from sanitized V3 seed.")
    parser.add_argument("--home", required=True, help="Target ATELIER_V2_HOME directory")
    parser.add_argument("--seed", required=True, help="Path to sanitized seed directory")
    args = parser.parse_args()

    product_v2_dir = Path(__file__).resolve().parents[1] / "v2-p07" / "v2"
    if not (product_v2_dir / "atelier.py").is_file():
        candidate = Path(args.seed).resolve().parent / "v2-p07" / "v2"
        if (candidate / "atelier.py").is_file():
            product_v2_dir = candidate

    res = bootstrap_home(product_v2_dir, Path(args.home).resolve(), Path(args.seed).resolve())
    sys.stdout.write(json.dumps(res, ensure_ascii=False) + "\n")
    sys.stdout.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
