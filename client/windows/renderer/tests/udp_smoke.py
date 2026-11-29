"""Loopback integration probe against a minimal NCLK1 response fixture (not HOME)."""
import socket, subprocess, sys, threading, time
exe = sys.argv[1]
sock=socket.socket(socket.AF_INET,socket.SOCK_DGRAM)
sock.bind(('127.0.0.1',0));sock.settimeout(0.2)
port=sock.getsockname()[1]
stop=threading.Event()
def server():
    while not stop.is_set():
        try: msg,addr=sock.recvfrom(256)
        except socket.timeout:continue
        parts=msg.decode().split()
        if len(parts)!=3 or parts[0]!='NCLK1': continue
        t2=time.monotonic_ns();t3=time.monotonic_ns()
        sock.sendto(f'NCLK1 {parts[1]} {parts[2]} {t2} {t3}'.encode(),addr)
t=threading.Thread(target=server,daemon=True);t.start()
try:
    p=subprocess.run([exe,'127.0.0.1',str(port)],capture_output=True,text=True,timeout=12)
    print(p.stdout,p.stderr)
    assert p.returncode==0, f'Exit={p.returncode}'
    assert 'READY accepted=' in p.stdout
finally:
    stop.set();t.join(timeout=1);sock.close()
