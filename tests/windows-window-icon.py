"""Verify the running Electron window exposes the Panedora icon to Windows."""

import ctypes
from ctypes import wintypes as win
from pathlib import Path
import struct
import sys

WM_GETICON = 0x007F
ICON_SMALL, ICON_BIG = 0, 1
SM_CXICON, SM_CXSMICON = 11, 49
IMAGE_ICON, LR_LOADFROMFILE = 1, 0x0010
DI_NORMAL = 3

user32 = ctypes.windll.user32
gdi32 = ctypes.windll.gdi32

user32.SendMessageW.argtypes = [win.HWND, win.UINT, win.WPARAM, win.LPARAM]
user32.SendMessageW.restype = win.HICON
user32.GetDpiForWindow.argtypes = [win.HWND]
user32.GetDpiForWindow.restype = win.UINT
user32.LoadImageW.argtypes = [win.HINSTANCE, win.LPCWSTR, win.UINT, ctypes.c_int, ctypes.c_int, win.UINT]
user32.LoadImageW.restype = win.HICON
user32.DestroyIcon.argtypes = [win.HICON]
user32.DrawIconEx.argtypes = [
    win.HDC, ctypes.c_int, ctypes.c_int, win.HICON, ctypes.c_int, ctypes.c_int,
    win.UINT, win.HBRUSH, win.UINT,
]

gdi32.CreateCompatibleDC.argtypes = [win.HDC]
gdi32.CreateCompatibleDC.restype = win.HDC
gdi32.CreateDIBSection.argtypes = [
    win.HDC, ctypes.c_void_p, win.UINT, ctypes.POINTER(ctypes.c_void_p), win.HANDLE, win.DWORD,
]
gdi32.CreateDIBSection.restype = win.HBITMAP
gdi32.SelectObject.argtypes = [win.HDC, win.HGDIOBJ]
gdi32.SelectObject.restype = win.HGDIOBJ
gdi32.DeleteObject.argtypes = [win.HGDIOBJ]
gdi32.DeleteDC.argtypes = [win.HDC]


def draw_icon(icon, size):
    # Top-down BGRA pixels, so the lower rows can be checked for clipping.
    header = ctypes.create_string_buffer(struct.pack("<IiiHHIIiiII", 40, size, -size, 1, 32, 0, 0, 0, 0, 0, 0))
    dc = gdi32.CreateCompatibleDC(None)
    assert dc, "Couldn't create a memory device context"
    try:
        pixels = ctypes.c_void_p()
        bitmap = gdi32.CreateDIBSection(dc, header, 0, ctypes.byref(pixels), None, 0)
        assert bitmap, "Couldn't allocate a bitmap for the window icon"
        previous = gdi32.SelectObject(dc, bitmap)
        try:
            length = size * size * 4
            ctypes.memset(pixels, 0, length)
            assert user32.DrawIconEx(dc, 0, 0, icon, size, size, 0, None, DI_NORMAL)
            gdi32.GdiFlush()
            return ctypes.string_at(pixels, length)
        finally:
            if previous:
                gdi32.SelectObject(dc, previous)
            gdi32.DeleteObject(bitmap)
    finally:
        gdi32.DeleteDC(dc)


handle, path, *flags = sys.argv[1:]
hwnd = int(handle)
if flags == ["--minimized"]:
    # Native visibility includes a minimized window that is still on the taskbar.
    user32.IsIconic.argtypes = user32.IsWindowVisible.argtypes = [win.HWND]
    user32.IsIconic.restype = user32.IsWindowVisible.restype = win.BOOL
    assert user32.IsIconic(hwnd), "The startup window is not minimized"
    assert user32.IsWindowVisible(hwnd), "The startup window is hidden from Windows"

ico = Path(path).read_bytes()
frame_count = struct.unpack_from("<H", ico, 4)[0]
sizes = {tuple(d or 256 for d in ico[6 + 16*i:8 + 16*i]) for i in range(frame_count)}
assert {(size, size) for size in (16, 20, 24, 32, 48, 256)} <= sizes, "Missing Windows icon sizes"

user32.SetProcessDPIAware()
dpi = user32.GetDpiForWindow(hwnd)
for name, kind, metric in (("small", ICON_SMALL, SM_CXSMICON), ("large", ICON_BIG, SM_CXICON)):
    size = user32.GetSystemMetrics(metric)
    native = user32.SendMessageW(hwnd, WM_GETICON, kind, dpi)
    assert native, f"The running Panedora window did not provide its {name} icon"
    expected = user32.LoadImageW(None, path, IMAGE_ICON, size, size, LR_LOADFROMFILE)
    assert expected, f"Windows couldn't load the {size}px Panedora icon"
    try:
        pixels = draw_icon(native, size)
        assert pixels == draw_icon(expected, size), f"The {name} window icon differs from the Panedora asset"
        bottom = pixels[4 * size * (size * 3 // 4):]
        assert any(bottom[i] for i in range(len(bottom)) if i % 4 != 3), f"The {name} window icon is clipped"
    finally:
        user32.DestroyIcon(expected)
    print(f"Windows exposed the full {size}px Panedora {name} window icon.")
