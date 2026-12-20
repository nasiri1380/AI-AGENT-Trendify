"""Trendify Desktop 1.2: visible, read-only Windows companion for the owner's bot."""
from __future__ import annotations

import argparse
import base64
import ctypes
import getpass
import hashlib
import json
import os
import queue
import re
import secrets
import shutil
import stat
import sys
import time
import threading
import unicodedata
import urllib.error
import urllib.request
from pathlib import Path

BASE = "https://ai-agent.7apdry7og7gb5wbuwav3ts.workers.dev/api/desktop/"
LIMIT = 8 * 1024 * 1024
POLL_SECONDS = 20
CACHE_SECONDS = 300
EXTENSIONS = set(".pdf .doc .docx .xls .xlsx .ppt .pptx .txt .csv .md .rtf .odt .ods .odp .png .jpg .jpeg .webp .gif .mp3 .wav .mp4 .mov".split())
HEX = re.compile(r"[0-9a-f]{64}\Z")
JOB_ID = re.compile(r"[0-9a-f-]{36}\Z")
BAD_NAME = re.compile(r'[\\/:*?"<>|\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]')
# Windows: reject system, hidden, offline and every reparse-point (junction, symlink, cloud placeholder).
BLOCKED_ATTRIBUTES = 0x2 | 0x4 | 0x400 | 0x1000

class BridgeError(Exception):
    def __init__(self, status: int = 0):
        super().__init__(f"HTTP {status}" if status else "Network error")
        self.status = status

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None

OPENER = urllib.request.build_opener(NoRedirect())

def request(token: str, endpoint: str, body=None, *, binary=False, timeout=45):
    if not HEX.fullmatch(token):
        raise ValueError("Invalid pairing token")
    # Only the built-in HTTPS origin and fixed protocol paths; never follow redirects.
    if endpoint not in {"poll","verify"} and not re.fullmatch(r"(result|upload|fail)/[0-9a-f-]{36}", endpoint):
        raise ValueError("Invalid API route")
    data = body if binary else json.dumps(body if body is not None else {}, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(BASE + endpoint, data=data, method="POST", headers={
        "Authorization": "Bearer " + token,
        "Content-Type": "application/octet-stream" if binary else "application/json",
        "User-Agent": "TrendifyDesktop/1.2",
    })
    try:
        with OPENER.open(req, timeout=timeout) as response:
            raw = response.read(32_769)
            if len(raw) > 32_768:
                raise BridgeError()
            answer = json.loads(raw)
            if not isinstance(answer, dict):
                raise BridgeError()
            return answer
    except urllib.error.HTTPError as exc:
        exc.close()
        raise BridgeError(exc.code) from None
    except (OSError, ValueError) as exc:
        raise BridgeError() from None

def blocked(st) -> bool:
    return stat.S_ISLNK(st.st_mode) or bool(getattr(st, "st_file_attributes", 0) & BLOCKED_ATTRIBUTES)

def root_check(root: Path) -> Path:
    root = Path(os.path.abspath(root))
    # No root drive, entire user profile, network share, or symlink/junction in the chosen path.
    if root == Path(root.anchor) or root == Path.home() or str(root).startswith("\\\\"):
        raise ValueError("Choose a specific local folder, not an entire drive or profile.")
    if os.name == "nt":
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.GetDriveTypeW.argtypes = [ctypes.c_wchar_p]
        kernel.GetDriveTypeW.restype = ctypes.c_uint
        if kernel.GetDriveTypeW(root.anchor) != 3:
            raise ValueError("Only a local fixed drive is supported.")
        for key in ("WINDIR", "ProgramFiles", "ProgramFiles(x86)", "APPDATA", "LOCALAPPDATA", "ProgramData"):
            if os.environ.get(key):
                protected = Path(os.path.abspath(os.environ[key]))
                if root == protected or root.is_relative_to(protected):
                    raise ValueError("System and application-data folders are not allowed.")
        # Also reject direct user/system parents such as C:\\Users.
        if len(root.parts) < 3:
            raise ValueError("Choose a specific subfolder, not a broad system directory.")
    for parent in [root, *root.parents]:
        st = parent.lstat()
        if (parent != Path(root.anchor) and blocked(st)) or not stat.S_ISDIR(st.st_mode):
            raise ValueError("Folder path contains a link, hidden/system directory or unavailable file.")
    return root

def validate_path(root: Path, path: Path):
    root_check(root)
    path = Path(os.path.abspath(path))
    rel = path.relative_to(root)
    if not rel.parts:
        raise ValueError("Not a file.")
    p = root
    for part in rel.parts:
        if part.startswith("."):
            raise ValueError("Hidden paths are excluded.")
        p = p / part
        st = p.lstat()
        if blocked(st):
            raise ValueError("Linked or unavailable path.")
        if p != path and not stat.S_ISDIR(st.st_mode):
            raise ValueError("Not a directory.")
    st = path.lstat()
    if (not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or
        not 0 < st.st_size <= LIMIT or path.suffix.lower() not in EXTENSIONS or
        len(path.name) > 180 or BAD_NAME.search(path.name)):
        raise ValueError("Unsupported file type, size, name or link.")
    return st

def verify_open_handle(file, path: Path):
    # Check the final native path of the already-open handle before any file bytes are read.
    if os.name == "nt":
        import msvcrt
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        fn = kernel.GetFinalPathNameByHandleW
        fn.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p, ctypes.c_uint32, ctypes.c_uint32]
        fn.restype = ctypes.c_uint32
        buf = ctypes.create_unicode_buffer(32768)
        n = fn(msvcrt.get_osfhandle(file.fileno()), buf, len(buf), 0)
        if not 0 < n < len(buf):
            raise ValueError("Unable to confirm final file path.")
        actual = buf.value
        prefix = "\\\\?\\"
        if not actual.startswith(prefix) or actual.startswith(prefix + "UNC\\"):
            raise ValueError("Unexpected final path.")
        actual = actual[len(prefix):]
        if os.path.normcase(os.path.normpath(actual)) != os.path.normcase(os.path.normpath(str(path))):
            raise ValueError("Final file path differs from the allowed path.")
    elif Path("/proc/self/fd").is_dir():
        if Path(os.readlink(f"/proc/self/fd/{file.fileno()}")) != path:
            raise ValueError("Final file path mismatch.")

def read_file(root: Path, path: Path) -> bytes:
    before = validate_path(root, path)
    with path.open("rb") as f:
        verify_open_handle(f, path)
        opened = os.fstat(f.fileno())
        if not os.path.samestat(before, opened) or not stat.S_ISREG(opened.st_mode) or opened.st_nlink != 1 or blocked(opened):
            raise ValueError("File changed before opening.")
        data = f.read(LIMIT + 1)
        after = os.fstat(f.fileno())
        if len(data) != before.st_size or len(data) > LIMIT or after.st_mtime_ns != before.st_mtime_ns or after.st_size != before.st_size:
            raise ValueError("File changed during reading.")
    return data

def normalize(value: str) -> str:
    return unicodedata.normalize("NFKC", value).casefold().replace("ي", "ی").replace("ك", "ک").replace("\u200c", "").strip()

def search(root: Path, query: str, *, max_entries=20000, max_seconds=18):
    root = root_check(root)
    query = normalize(query)
    if not query or len(query) > 160 or query in {".", "*"}:
        return [], {}
    terms = query.split()
    matches = []
    visited = 0
    deadline = time.monotonic() + max_seconds
    # No unbounded filesystem walk. Prune all external links/reparse points.
    for folder, dirs, files in os.walk(root, topdown=True, followlinks=False):
        current = Path(folder)
        if time.monotonic() >= deadline or visited >= max_entries:
            break
        kept = []
        for name in dirs:
            visited += 1
            if visited >= max_entries or time.monotonic() >= deadline:
                break
            try:
                st = (current / name).lstat()
                if not name.startswith(".") and not blocked(st) and stat.S_ISDIR(st.st_mode):
                    kept.append(name)
            except OSError:
                pass
        dirs[:] = kept
        for name in files:
            visited += 1
            if visited >= max_entries or time.monotonic() >= deadline:
                break
            if not all(term in normalize(name) for term in terms):
                continue
            path = current / name
            try:
                st = validate_path(root, path)
                matches.append((st.st_mtime_ns, path))
            except (OSError, ValueError):
                continue
    items, cache = [], {}
    for _, path in sorted(matches, key=lambda x: x[0], reverse=True):
        if len(items) == 5 or time.monotonic() >= deadline:
            break
        try:
            data = read_file(root, path)
        except (OSError, ValueError):
            continue
        key = secrets.token_hex(32)
        entry = dict(key=key, name=path.name, size=len(data), sha256=hashlib.sha256(data).hexdigest())
        items.append(entry)
        cache[key] = (path, entry)
    return items, cache

def approved_file(root: Path, selection: dict, cache: dict) -> bytes:
    # Only opaque keys returned by this local search can be uploaded. Arbitrary paths from cloud are never accepted.
    key = selection.get("key")
    if not isinstance(key, str) or key not in cache:
        raise ValueError("Search expired or invalid selection.")
    path, expected = cache[key]
    if selection != expected:
        raise ValueError("Selection metadata changed.")
    data = read_file(root, path)
    if len(data) != expected["size"] or hashlib.sha256(data).hexdigest() != expected["sha256"]:
        raise ValueError("File content changed after search.")
    return data

# Windows per-user DPAPI: no plaintext credential or bot token is written to disk.
def dpapi(data: bytes, *, decrypt=False) -> bytes:
    from ctypes import wintypes
    class DATA_BLOB(ctypes.Structure):
        _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_ubyte))]
    source = (ctypes.c_ubyte * len(data)).from_buffer_copy(data)
    inp = DATA_BLOB(len(data), ctypes.cast(source, ctypes.POINTER(ctypes.c_ubyte)))
    out = DATA_BLOB()
    crypt = ctypes.WinDLL("crypt32", use_last_error=True)
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    fn = crypt.CryptUnprotectData if decrypt else crypt.CryptProtectData
    fn.argtypes = [ctypes.POINTER(DATA_BLOB), ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(DATA_BLOB)]
    fn.restype = wintypes.BOOL
    kernel.LocalFree.argtypes = [ctypes.c_void_p]
    kernel.LocalFree.restype = ctypes.c_void_p
    if not fn(ctypes.byref(inp), None, None, None, None, 1, ctypes.byref(out)):
        raise OSError("Windows credential protection failed.")
    try:
        return ctypes.string_at(out.pbData, out.cbData)
    finally:
        kernel.LocalFree(out.pbData)

def config_path():
    return Path(os.environ["LOCALAPPDATA"]) / "TrendifyDesktop" / "config.json"

class SetupCancelled(Exception):
    pass

def clean_token(value: str) -> str:
    # Permit clipboard whitespace and uppercase hex, but never silently remove internal characters.
    token = value.strip().lower()
    if not HEX.fullmatch(token):
        raise ValueError("Token must contain exactly 64 hexadecimal characters. Copy it again from Mini App.")
    return token

def select_root(value: str) -> Path:
    default = Path.home() / "TrendifyShare"
    value = value.strip().strip('"')
    path = Path(value) if value else default
    if path == default:
        default.mkdir(exist_ok=True)
    return root_check(path)

def setup_inputs(token_text, folder_text, allowed):
    token = clean_token(token_text)
    if not allowed:
        raise ValueError("Check 'I authorize read-only access to this folder'.")
    try:
        root = select_root(folder_text)
    except ValueError as exc:
        raise ValueError(str(exc) + " Click Use default folder to continue.") from None
    except OSError:
        raise ValueError("Folder is missing or cannot be opened. Click Use default folder.") from None
    return token, root

def connection_error(exc):
    code = exc.status
    if code == 401:
        return "Invalid or revoked token. Create a new token in the Telegram Mini App and paste it."
    if code == 404:
        return "The server does not support connection verification yet. Update the Worker."
    if code == 403:
        return "Connection blocked (HTTP 403). Check the internet connection on this computer."
    if code == 0:
        return "Cannot reach Trendify (network, HTTPS, or timeout). Check this computer's internet and try again."
    return f"Trendify server returned HTTP {code}. Try again later."

def verify_device(token):
    try:
        response = request(token, "verify", timeout=12)
    except BridgeError as exc:
        raise ValueError(connection_error(exc)) from None
    if response.get("ok") is not True or not isinstance(response.get("name"), str):
        raise ValueError("Server returned an unexpected verification response.")
    return response["name"]

def save_config(token, root):
    cfg = config_path()
    cfg.parent.mkdir(exist_ok=True)
    protected = base64.b64encode(dpapi(token.encode("ascii"))).decode("ascii")
    tmp = cfg.with_suffix(".tmp")
    tmp.write_text(json.dumps({"root": str(root), "token_dpapi": protected}, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, cfg)

def setup_gui():
    """Validate input, verify the server without claiming a job, and report each failure clearly."""
    import tkinter as tk
    from tkinter import ttk, filedialog, messagebox
    window = tk.Tk()
    window.title("Trendify Desktop 1.2 - Connect device")
    window.resizable(True, True)
    window.minsize(560, 390)
    result = []
    frame = ttk.Frame(window, padding=18)
    frame.pack(fill="both", expand=True)
    frame.columnconfigure(0, weight=1)
    ttk.Label(frame, text="Connect your computer", font=("Segoe UI", 16, "bold")).grid(row=0, column=0, columnspan=2, sticky="w")
    ttk.Label(frame, text="1. Copy the token from Telegram /dashboard > Services > Devices.").grid(row=1, column=0, columnspan=2, sticky="w", pady=(8, 8))
    ttk.Label(frame, text="Device token (64 characters)").grid(row=2, column=0, columnspan=2, sticky="w")
    token_var = tk.StringVar()
    token_field = ttk.Entry(frame, textvariable=token_var, show="*")
    token_field.grid(row=3, column=0, sticky="ew", pady=5)
    status = tk.StringVar(value="Paste the token and confirm folder access.")
    def show_error(message):
        status.set(message)
        messagebox.showerror("Connection not started", message, parent=window)
    def paste_token():
        try:
            token_var.set(window.clipboard_get().strip())
            token_field.icursor("end")
            token_field.focus_set()
            status.set("Token pasted. " + str(len(token_var.get())) + " of 64 characters.")
        except tk.TclError:
            show_error("Clipboard is empty. Copy the token from Telegram first.")
    paste_button = ttk.Button(frame, text="Paste token", command=paste_token)
    paste_button.grid(row=3, column=1, padx=(8,0))
    visible = tk.BooleanVar(value=False)
    ttk.Checkbutton(frame, text="Show token", variable=visible, command=lambda: token_field.configure(show="" if visible.get() else "*")).grid(row=4, column=0, sticky="w")
    ttk.Label(frame, text="2. Choose a specific folder (whole drives are not allowed).").grid(row=5, column=0, columnspan=2, sticky="w", pady=(12,3))
    folder = tk.StringVar(value=str(Path.home() / "TrendifyShare"))
    folder_field = ttk.Entry(frame, textvariable=folder)
    folder_field.grid(row=6, column=0, sticky="ew", pady=5)
    def browse():
        selected = filedialog.askdirectory(parent=window, initialdir=str(Path.home()), mustexist=True)
        if selected:
            folder.set(selected)
    browse_button=ttk.Button(frame, text="Browse", command=browse)
    browse_button.grid(row=6, column=1, padx=(8,0))
    default_button=ttk.Button(frame, text="Use default folder", command=lambda: folder.set(str(Path.home() / "TrendifyShare")))
    default_button.grid(row=7, column=0, sticky="w", pady=(0,5))
    allowed = tk.BooleanVar(value=False)
    permit=ttk.Checkbutton(frame, text="I authorize read-only access to this folder.", variable=allowed)
    permit.grid(row=8, column=0, columnspan=2, sticky="w", pady=(7,4))
    ttk.Label(frame, textvariable=status, wraplength=510).grid(row=9, column=0, columnspan=2, sticky="w", pady=(8,10))
    messages = queue.Queue()
    checking = False
    def set_busy(busy):
        nonlocal checking
        checking = busy
        for widget in (token_field, paste_button, folder_field, browse_button, default_button, permit, connect_button):
            widget.configure(state="disabled" if busy else "normal")
        connect_button.configure(text="Checking connection..." if busy else "Connect")
    def finish(token, root):
        try:
            outcome, value = messages.get_nowait()
        except queue.Empty:
            window.after(100, lambda: finish(token, root))
            return
        set_busy(False)
        if outcome == "error":
            show_error(value)
            return
        try:
            save_config(token, root)
        except (OSError, ValueError, KeyError):
            show_error("Token verified, but Windows could not save the encrypted configuration. Check permissions in your user profile.")
            return
        result.append((token, root))
        token_var.set("")
        status.set("Token verified and settings saved.")
        messagebox.showinfo("Connection verified", "Device "+value+" verified. Trendify will now start. Keep its console open and send /pc_status in Telegram.", parent=window)
        window.destroy()
    def connect():
        if checking:
            return
        try:
            token, root = setup_inputs(token_var.get(), folder.get(), allowed.get())
        except ValueError as exc:
            show_error(str(exc))
            return
        status.set("Checking the token with Trendify over HTTPS. Please wait...")
        set_busy(True)
        def check():
            try:
                messages.put(("ok", verify_device(token)))
            except ValueError as exc:
                messages.put(("error", str(exc)))
            except Exception:
                messages.put(("error", "Unexpected connection failure. Check internet and try again."))
        threading.Thread(target=check, daemon=True).start()
        window.after(100, lambda: finish(token, root))
    def cancel():
        # The background check is authentication only; cancel never saves configuration.
        token_var.set("")
        window.destroy()
    connect_button=ttk.Button(frame, text="Connect", command=connect)
    connect_button.grid(row=10, column=0, sticky="e")
    ttk.Button(frame, text="Cancel", command=cancel).grid(row=10, column=1, padx=(8,0))
    window.bind("<Return>", lambda _event: connect())
    window.protocol("WM_DELETE_WINDOW", cancel)
    window.after(100, token_field.focus_set)
    window.mainloop()
    if not result:
        raise SetupCancelled()
    return result[0]

def setup_console():
    print("Create a device token in Telegram: /dashboard > Services > Devices.")
    print("Token input is hidden. Paste using right-click or Ctrl+V and then press Enter.")
    while True:
        try:
            token = clean_token(getpass.getpass("Device token (hidden): "))
            break
        except ValueError as exc:
            print(str(exc))
    default = Path.home() / "TrendifyShare"
    value = input(f"Allowed folder [Enter for {default}]: ")
    root = select_root(value)
    print("Only files in this folder may be searched and transferred:", root)
    if input("Authorize read-only access to this folder? Type YES: ").strip() != "YES":
        raise SetupCancelled()
    return token, root

def setup(force_console=False):
    if not force_console:
        try:
            import tkinter as tk
        except ImportError:
            print("Graphical setup is unavailable (Tkinter missing). Using console setup.")
        else:
            try:
                return setup_gui()
            except tk.TclError:
                print("Graphical setup could not open. Using console setup.")
    token, root = setup_console()
    print("Checking the token with Trendify...", flush=True)
    print("Verified device:", verify_device(token))
    save_config(token, root)
    return token, root

def load_config():
    cfg = json.loads(config_path().read_text(encoding="utf-8"))
    token = dpapi(base64.b64decode(cfg["token_dpapi"], validate=True), decrypt=True).decode("ascii")
    if not HEX.fullmatch(token):
        raise ValueError("Saved token not valid.")
    return token, root_check(Path(cfg["root"]))

class Metrics:
    def __init__(self):
        self.prev = None
    def sample(self, root):
        result = {}
        try:
            total, _, free = shutil.disk_usage(root)
            result["disk"] = round((total - free) * 100 / total)
        except (OSError, ZeroDivisionError):
            pass
        if os.name == "nt":
            from ctypes import wintypes
            class MEMORY(ctypes.Structure):
                _fields_ = [("length", wintypes.DWORD), ("load", wintypes.DWORD)] + [(x, ctypes.c_uint64) for x in ("totalPhys","availPhys","totalPage","availPage","totalVirt","availVirt","availExt")]
            kernel = ctypes.WinDLL("kernel32", use_last_error=True)
            kernel.GlobalMemoryStatusEx.argtypes = [ctypes.POINTER(MEMORY)]
            kernel.GlobalMemoryStatusEx.restype = wintypes.BOOL
            mem = MEMORY()
            mem.length = ctypes.sizeof(mem)
            if kernel.GlobalMemoryStatusEx(ctypes.byref(mem)):
                result["ram"] = int(mem.load)
            idle, ktime, user = wintypes.FILETIME(), wintypes.FILETIME(), wintypes.FILETIME()
            kernel.GetSystemTimes.argtypes = [ctypes.POINTER(wintypes.FILETIME)] * 3
            kernel.GetSystemTimes.restype = wintypes.BOOL
            if kernel.GetSystemTimes(ctypes.byref(idle), ctypes.byref(ktime), ctypes.byref(user)):
                convert = lambda x: (x.dwHighDateTime << 32) | x.dwLowDateTime
                cur = (convert(idle), convert(ktime) + convert(user))
                if self.prev and cur[1] > self.prev[1]:
                    result["cpu"] = max(0, min(100, round(100 * (1 - (cur[0] - self.prev[0]) / (cur[1] - self.prev[1])))))
                self.prev = cur
        return result

def run(token, root):
    cache = {}
    stats = Metrics()
    connected = False
    print("Trendify Desktop running. Keep this window open. Ctrl+C stops it.")
    while True:
        try:
            for id_ in list(cache):
                if time.monotonic() >= cache[id_][0]:
                    cache.pop(id_, None)
            reply = request(token, "poll", {"metrics": stats.sample(root)})
            if not connected:
                print("Connected to Trendify. Send /pc_status in Telegram.", flush=True)
                connected = True
            job = reply.get("job")
            if isinstance(job, dict) and JOB_ID.fullmatch(str(job.get("id", ""))):
                id_, action = job["id"], job.get("action")
                if action not in {"search", "upload"}:
                    raise BridgeError()
                try:
                    if action == "search":
                        query = job.get("query")
                        if not isinstance(query, str):
                            raise ValueError("Invalid search")
                        items, entries = search(root, query)
                        cache[id_] = (time.monotonic() + CACHE_SECONDS, entries)
                        request(token, "result/" + id_, {"items": items})
                        print(f"Search completed: {len(items)} eligible result(s).", flush=True)
                    else:
                        _, entries = cache.pop(id_, (0, {}))
                        selection = job.get("selection")
                        if not isinstance(selection, dict):
                            raise ValueError("Invalid selection")
                        data = approved_file(root, selection, entries)
                        # Never retry a file upload automatically, to avoid duplicate Telegram delivery.
                        request(token, "upload/" + id_, data, binary=True)
                        print("Approved file delivered.", flush=True)
                except (OSError, ValueError, BridgeError) as exc:
                    cache.pop(id_, None)
                    print("Job was canceled, changed, expired, or could not be delivered.", flush=True)
                    if isinstance(exc, BridgeError) and exc.status == 401:
                        raise
                    try:
                        request(token, "fail/" + id_)
                    except BridgeError as e:
                        if e.status == 401:
                            raise
        except BridgeError as exc:
            if exc.status == 401:
                print("Device token revoked or invalid. Run Setup again.")
                return 1
            connected = False
            print("Connection interrupted: "+connection_error(exc)+" Retrying shortly.", flush=True)
        time.sleep(POLL_SECONDS)

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--setup", action="store_true", help="Pair a device again and choose its folder.")
    parser.add_argument("--console-setup", action="store_true", help="Use the console setup only if needed.")
    parser.add_argument("--forget", action="store_true", help="Remove only the local saved configuration.")
    args = parser.parse_args()
    if os.name != "nt":
        print("This companion is intended for Windows 11.")
        return 1
    if args.forget:
        config_path().unlink(missing_ok=True)
        print("Local configuration removed. Revoke the device in Telegram too.")
        return 0
    try:
        token, root = setup(args.console_setup) if args.setup or args.console_setup or not config_path().exists() else load_config()
        return run(token, root)
    except SetupCancelled:
        print("Setup canceled. No new credentials saved.")
        return 0
    except KeyboardInterrupt:
        print("\nTrendify Desktop stopped.")
        return 0
    except (OSError, ValueError, KeyError, BridgeError):
        print("Setup or configuration failed. Check the folder and pairing token; run --setup again.")
        return 1

if __name__ == "__main__":
    sys.exit(main())
