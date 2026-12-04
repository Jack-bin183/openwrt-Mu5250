#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Package only the pycrate modules imported by U60 RRC/NAS decoding.

The output is a pure-Python zip suitable for PYTHONPATH. The source checkout and
its LGPL-2.1-or-later license remain unmodified.
"""
import argparse
import os
from pathlib import Path
import sys
import zipfile


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="Path to a pycrate source checkout")
    parser.add_argument("output", type=Path, help="Destination pycrate.zip")
    args = parser.parse_args()
    root = args.source.resolve()
    output = args.output.resolve()
    if not (root / "pycrate_asn1dir" / "RRCNR.py").is_file():
        parser.error("RRCNR.py was not found below the supplied source directory")
    if not (root / "pycrate_mobile" / "NAS5G.py").is_file():
        parser.error("NAS5G.py was not found below the supplied source directory")

    sys.path.insert(0, str(root))
    from pycrate_asn1dir import RRCNR, RRCLTE  # noqa: F401
    from pycrate_mobile import NASLTE, NAS5G  # noqa: F401

    files = set()
    for module in list(sys.modules.values()):
        path = getattr(module, "__file__", None)
        if not path:
            continue
        path = Path(os.path.realpath(path))
        if path.suffix == ".pyc":
            path = path.with_suffix(".py")
        try:
            path.relative_to(root)
        except ValueError:
            continue
        if path.is_file():
            files.add(path)

    output.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for path in sorted(files):
            archive.write(path, path.relative_to(root).as_posix())

    print("modules=%d" % len(files))
    print("uncompressed_bytes=%d" % sum(path.stat().st_size for path in files))
    print("archive=%s bytes=%d" % (output, output.stat().st_size))


if __name__ == "__main__":
    main()
