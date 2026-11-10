"""Adapter mappings and operation intents, not another campus source of truth."""

from contextlib import contextmanager
import os
from pathlib import Path
import stat
import time
from .protocol import ServiceFailure,canonical,_pairs,_limits
import json


MAX_JOURNAL=32*1024*1024


class AdapterJournal:
    def __init__(self,root):
        self.root=Path(root)
        if self.root.is_symlink() or not self.root.is_dir():raise ServiceFailure("unavailable")
        self.path=self.root/"mappings.jsonl"
        self.lock=self.root/"mappings.lock"
        self.minimum_size=0

    @contextmanager
    def locked(self):
        if self.lock.is_symlink():raise ServiceFailure("unavailable")
        descriptor=os.open(self.lock,os.O_CREAT|os.O_RDWR,0o600)
        acquired=False
        try:
            deadline=time.monotonic()+1
            while not acquired:
                try:
                    os.lseek(descriptor,0,os.SEEK_SET)
                    if os.name=="nt":
                        import msvcrt
                        msvcrt.locking(descriptor,msvcrt.LK_NBLCK,1)
                    else:
                        import fcntl
                        fcntl.flock(descriptor,fcntl.LOCK_EX|fcntl.LOCK_NB)
                    acquired=True
                except OSError:
                    if time.monotonic()>=deadline:raise ServiceFailure("busy") from None
                    time.sleep(.02)
            yield
        finally:
            if acquired:
                os.lseek(descriptor,0,os.SEEK_SET)
                if os.name=="nt":
                    import msvcrt
                    msvcrt.locking(descriptor,msvcrt.LK_UNLCK,1)
                else:
                    import fcntl
                    fcntl.flock(descriptor,fcntl.LOCK_UN)
            os.close(descriptor)

    def _read(self):
        if not self.path.exists():
            if self.minimum_size:raise ServiceFailure("unavailable")
            return {},0,0
        info=self.path.lstat()
        if not stat.S_ISREG(info.st_mode) or self.path.is_symlink() or info.st_nlink!=1 or not self.minimum_size<=info.st_size<=MAX_JOURNAL:raise ServiceFailure("unavailable")
        data=self.path.read_bytes()
        if len(data)!=info.st_size or data and not data.endswith(b"\n"):raise ServiceFailure("unavailable")
        rows={};sequence=0
        for raw in data.splitlines():
            row=json.loads(raw.decode("utf-8"),object_pairs_hook=_pairs);_limits(row)
            if set(row)!={"sequence","kind","key","value"} or row["sequence"]!=sequence+1 or canonical(row).encode()!=raw:raise ServiceFailure("unavailable")
            if not isinstance(row["kind"],str) or not isinstance(row["key"],str):raise ServiceFailure("unavailable")
            sequence+=1;rows[(row["kind"],row["key"])]=row["value"]
        self.minimum_size=info.st_size
        return rows,sequence,info.st_size

    def get(self,kind,key):
        with self.locked():return self._read()[0].get((kind,key))

    def all(self,kind):
        with self.locked():return {key:value for (category,key),value in self._read()[0].items() if category==kind}

    def update(self,kind,key,change):
        with self.locked():
            rows,sequence,size=self._read();old=rows.get((kind,key));value=change(old)
            if old==value:return value
            row=dict(sequence=sequence+1,kind=kind,key=key,value=value);_limits(row)
            data=canonical(row).encode()+b"\n"
            if len(data)>1048577 or size+len(data)>MAX_JOURNAL:raise ServiceFailure("quota-exhausted")
            descriptor=os.open(self.path,os.O_CREAT|os.O_APPEND|os.O_WRONLY,0o600)
            try:
                opened=os.fstat(descriptor)
                if not stat.S_ISREG(opened.st_mode) or opened.st_nlink!=1 or opened.st_size!=size:raise ServiceFailure("unavailable")
                remaining=data
                while remaining:
                    written=os.write(descriptor,remaining)
                    if written<=0:raise ServiceFailure("unavailable")
                    remaining=remaining[written:]
                os.fsync(descriptor)
            finally:os.close(descriptor)
            self.minimum_size=size+len(data)
            return value
