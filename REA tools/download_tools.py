import os, sys, time, urllib.request, concurrent.futures, threading, math
root = r'C:\Users\demo\Documents\Default Project\black eclipse\REA tools\downloads'
files = [
 ('ghidra_12.1.4_PUBLIC_20260921.zip', 'https://github.com/NationalSecurityAgency/ghidra/releases/download/Ghidra_12.1.4_build/ghidra_12.1.4_PUBLIC_20260921.zip', 569649598),
 ('OpenJDK21U-jdk_x64_windows_hotspot_21.0.13.1_2.zip', 'https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13.1%2B2/OpenJDK21U-jdk_x64_windows_hotspot_21.0.13.1_2.zip', 205447663),
 ('Cutter-v2.5.0-Windows-x86_64.zip', 'https://github.com/rizinorg/cutter/releases/download/v2.5.0/Cutter-v2.5.0-Windows-x86_64.zip', 140530846),
 ('rizin-windows-static-v0.9.1.zip', 'https://github.com/rizinorg/rizin/releases/download/v0.9.1/rizin-windows-static-v0.9.1.zip', None),
]
CHUNK = 4 * 1024 * 1024
lock = threading.Lock()
def head_size(url):
    req = urllib.request.Request(url, method='HEAD', headers={'User-Agent':'Mozilla/5.0'})
    with urllib.request.urlopen(req, timeout=60) as r:
        return int(r.headers.get('Content-Length') or 0), r.headers.get('Accept-Ranges','')
jobs = []
for name, url, size in files:
    path = os.path.join(root, name)
    if size is None:
        size, ar = head_size(url)
        print('HEAD', name, size, ar, flush=True)
    if os.path.exists(path) and os.path.getsize(path) == size:
        print('have', name, flush=True); continue
    with open(path, 'wb') as f:
        f.truncate(size)
    n = math.ceil(size / CHUNK)
    for i in range(n):
        jobs.append((name, url, path, size, i))
print('total jobs', len(jobs), flush=True)
def fetch(job):
    name, url, path, size, i = job
    start = i * CHUNK; end = min(size, start + CHUNK) - 1
    for attempt in range(8):
        try:
            req = urllib.request.Request(url, headers={'Range': f'bytes={start}-{end}', 'User-Agent':'Mozilla/5.0'})
            with urllib.request.urlopen(req, timeout=180) as r:
                data = r.read()
            if len(data) != end - start + 1:
                raise IOError(f'short {len(data)}')
            with lock:
                with open(path, 'r+b') as f:
                    f.seek(start); f.write(data)
            return len(data)
        except Exception as e:
            print('retry', name, i, attempt, repr(e), flush=True)
            time.sleep(2 + attempt * 2)
    raise RuntimeError(f'failed {name} chunk {i}')
t0 = time.time(); done = 0; done_bytes = 0
with concurrent.futures.ThreadPoolExecutor(max_workers=24) as ex:
    futs = {ex.submit(fetch, j): j for j in jobs}
    for fut in concurrent.futures.as_completed(futs):
        b = fut.result(); done += 1; done_bytes += b
        if done % 10 == 0 or done == len(jobs):
            print(f'{done}/{len(jobs)} chunks {done_bytes/1048576:.0f}MB in {time.time()-t0:.0f}s', flush=True)
print('ALL DONE', flush=True)
