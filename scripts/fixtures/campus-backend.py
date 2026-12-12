"""Create a synthetic backend or launch its service; never opens existing user data."""
import json
import os
from pathlib import Path
import sys

backend=os.environ.get("LCA_TEST_STUDENT_HUB_ROOT") or (sys.argv[3] if len(sys.argv)>3 else None)
if not backend:raise RuntimeError("explicit backend checkout required")
repo=Path(__file__).resolve().parents[2]
sys.path[:0]=[str(Path(backend)/"src"),str(repo/"plugin-packages/campus-assistant")]
if sys.argv[1]=="--serve":
    # Synthetic process-loss switch, available only in this fixture launcher.
    import threading
    import time
    crash=Path(sys.argv[2]).parent/"crash-service.fixture"
    def watch():
        while True:
            if crash.exists():os._exit(42)
            time.sleep(.05)
    threading.Thread(target=watch,daemon=True).start()
    from service.protocol import serve
    from service.runtime import Application
    serve(Application(Path(sys.argv[2]),Path(os.environ["LCA_SERVICE_STATE_DIR"])))
else:
    from student_hub.store import StudentHubStore
    from student_hub.model import ArtifactInput
    from student_hub.facade_storage import prepare_existing,inspect_existing
    root=Path(sys.argv[2]).resolve();root.mkdir(parents=True,exist_ok=True)
    database=root/"synthetic.sqlite3"
    if database.exists():raise RuntimeError("fixture database already exists")
    store=StudentHubStore(database);store.initialize();store.ensure_source("synthetic","synthetic","Synthetic campus")
    store.upsert_artifact(ArtifactInput("synthetic","one","synthetic","a"*64,dict(text="CAMPUS_PRIVATE_SYNTHETIC_ORIGINAL Assignment deadline 2030-01-02."),subject="Synthetic assignment"))
    prepare_existing(store,{"synthetic-account":["synthetic"]})
    metadata=inspect_existing(database)["metadata"]
    config=root/"synthetic.toml"
    config.write_text('[database]\npath = '+json.dumps(str(database))+'\n[application.accounts]\nsynthetic-account = ["synthetic"]\n[application.scans]\nenabled = false\n',encoding="utf-8")
    (root/"fixture.json").write_text(json.dumps(dict(config=str(config),database=str(database),values={"source-ids":'["synthetic"]',"account":"synthetic-account",
        "backend-instance":metadata["instance_id"],"dataset-epoch":metadata["dataset_epoch"]})),encoding="utf-8")
    print("synthetic campus backend prepared")
