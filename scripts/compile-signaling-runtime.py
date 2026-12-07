#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Create a deterministic zipimport runtime with target-CPython bytecode and source fallback."""
import argparse
import os
from pathlib import Path
import py_compile
import tempfile
import zipfile


def build(source, dest):
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        tmp = Path(tmp)
        out = tmp / 'runtime.zip'
        with zipfile.ZipFile(source) as src, zipfile.ZipFile(out, 'w') as archive:
            for name in sorted(src.namelist()):
                if name.endswith('/') or name.endswith('.pyc'):
                    continue
                data = src.read(name)
                add(archive, name, data)
                if name.endswith('.py'):
                    text, code = tmp / 'module.py', tmp / 'module.pyc'
                    text.write_bytes(data)
                    py_compile.compile(str(text), cfile=str(code), dfile=name, doraise=True,
                                       invalidation_mode=py_compile.PycInvalidationMode.UNCHECKED_HASH)
                    add(archive, name + 'c', code.read_bytes())
        os.replace(out, dest)


def add(archive, name, data):
    info = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
    info.external_attr = 0o100644 << 16
    archive.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=6)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('destination', type=Path)
    args = parser.parse_args()
    build(args.source, args.destination)
