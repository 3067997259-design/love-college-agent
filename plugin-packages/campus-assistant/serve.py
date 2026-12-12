"""Trusted local-service entry point; Student Hub must be independently installed."""

import argparse
import os
from pathlib import Path
import sys


def main():
    try:
        parser=argparse.ArgumentParser(description="LCA campus facade local service")
        parser.add_argument("--config",required=True)
        args=parser.parse_args()
        config=Path(args.config)
        state=Path(os.environ["LCA_SERVICE_STATE_DIR"])
        if not config.is_absolute() or not state.is_absolute():raise ValueError()
        from service.protocol import serve
        from service.runtime import Application
        serve(Application(config,state))
    except Exception:
        # Configuration paths, upstream exceptions and private originals never
        # cross into DSH stderr/logs. Main receives a bounded unavailable state.
        sys.stderr.write("campus_service_unavailable\n")
        return 1
    return 0


if __name__=="__main__":raise SystemExit(main())
