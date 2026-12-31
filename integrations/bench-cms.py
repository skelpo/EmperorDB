"""Run from the repository with a clean Statamic benchmark site and disposable servers."""
import argparse
from contextlib import ExitStack
import json
import math
import os
from pathlib import Path
from statistics import median
import subprocess as sp
import sys
import tempfile

here = Path(__file__).resolve().parent
sys.dont_write_bytecode = True
sys.path.insert(0, str(here / 'sqlite-vfs'))
from fixture import server
from bench_servers import mysql, postgres


def run(args, root):
    (root / 'statamic.sqlite').touch()
    data = {}
    with ExitStack() as stack:
        if 'statamic' in args.cms:
            stack.enter_context(mysql(root))
        stack.enter_context(postgres(root))
        stack.enter_context(server(args.server, root / 'data'))
        if 'payload' in args.cms:
            sp.run(['createdb', '-h', root, '-U', 'postgres', 'payload'], check=True)
        for cms in args.cms:
            engines = ['pgsql', 'sqlite', 'emperor', 'embedded']
            if cms == 'statamic':
                engines.append('mysql')
            data[cms] = {db: [] for db in engines}
            for phase in ['seed', *range(args.rounds), 'verify']:
                start = phase % len(engines) if isinstance(phase, int) else 0
                for db in engines[start:] + engines[:start]:
                    print(cms, phase, db, flush=True)
                    name = {'pgsql': 'postgres', 'mysql': 'app'}.get(db, str(root / 'statamic.sqlite'))
                    env = dict(os.environ, EMPEROR_DIRECTORY=str(root / (cms + '-embedded' if db == 'embedded' else 'data')),
                               PAYLOAD_TELEMETRY_DISABLED='true', NODE_ENV='development',
                               DB_CONNECTION=db, DB_DATABASE=name, DB_HOST=str(root),
                               DB_SOCKET=str(root / 'm.sock'), DB_PASSWORD='', DB_URL='', DB_PORT='5432',
                               DB_USERNAME='postgres' if db == 'pgsql' else 'root')
                    file = root / f'{cms}-{db}-{phase}.json'
                    count = args.rounds * args.samples if phase == 'verify' else args.samples
                    cmd = ['php', here / cms / 'bench.php'] if cms == 'statamic' else ['node', '--experimental-ffi', here / cms / 'bench.mjs']
                    cwd = args.site if cms == 'statamic' else root
                    sp.run([*cmd, db, str(phase), str(count), str(args.size), file],
                           env=env, cwd=cwd, check=True, timeout=180, stdin=sp.DEVNULL)
                    if not file.exists():
                        raise RuntimeError(f'{cms} {db} did not finish {phase}')
                    if isinstance(phase, int):
                        batch = json.loads(file.read_text())
                        if len(batch) != 4 or any(len(times) != count for times in batch.values()):
                            raise RuntimeError('Missing timing samples')
                        data[cms][db].append(batch)
    return data


def report(data):
    for cms, engines in data.items():
        for db, batches in engines.items():
            for op in batches[0]:
                times = sorted(x for batch in batches for x in batch[op])
                print(f'{cms:10} {db:8} {op:6} median {median(times):8.3f} ms  p95 {times[math.ceil(.95 * len(times))-1]:8.3f} ms')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ['server', 'site', 'output']:
        parser.add_argument(name, type=Path)
    parser.add_argument('--cms', nargs='+', choices=['statamic', 'payload'], default=['statamic', 'payload'])
    parser.add_argument('--rounds', type=int, default=4)
    parser.add_argument('--samples', type=int, default=25)
    parser.add_argument('--size', type=int, default=200)
    args = parser.parse_args()
    if 'statamic' in args.cms and not os.getenv('EMPEROR_LIBRARY'):
        parser.error('Set EMPEROR_LIBRARY to an absolute path to the native library')
    if args.size < 10 or min(args.samples, args.rounds) < 1:
        parser.error('Use at least 10 rows and positive samples and rounds')
    with tempfile.TemporaryDirectory(dir='/tmp') as tmp:
        data = run(args, Path(tmp).resolve())
    args.output.write_text(json.dumps({'size': args.size, 'results': data}, indent=1) + '\n')
    report(data)
