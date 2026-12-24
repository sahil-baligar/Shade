// Keeps clicks on Shade's non-focusable window.
//
// On a click, Windows asks the window whether to activate (WM_MOUSEACTIVATE). For a non-focusable
// window Chromium sometimes answers MA_NOACTIVATEANDEAT, which discards the mouse-down and freezes
// the UI. This subclass answers MA_NOACTIVATE instead: the click is delivered, focus stays put.
// It's native on purpose: a JavaScript window procedure crashes Electron when a message arrives
// while V8 can't be re-entered.
//
// Build (x64 Native Tools prompt): cl /nologo /O2 /LD clickkeeper.c user32.lib comctl32.lib

#include <windows.h>
#include <commctrl.h>

static LRESULT CALLBACK KeepClicksProc(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp, UINT_PTR id, DWORD_PTR data) {
    if (msg == WM_MOUSEACTIVATE) return MA_NOACTIVATE;
    if (msg == WM_NCDESTROY) RemoveWindowSubclass(hwnd, KeepClicksProc, id);
    return DefSubclassProc(hwnd, msg, wp, lp);
}

__declspec(dllexport) int KeepClicks(HWND hwnd) {
    return SetWindowSubclass(hwnd, KeepClicksProc, 1, 0) ? 1 : 0;
}
