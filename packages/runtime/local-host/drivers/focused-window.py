"""Read X11 focus and walk to its titled parent, without changing focus or sending input.

Says whether the focused window is an application's or the window manager's own window (`application`): a manager's
frame or focus proxy takes no typing, and its shortcuts belong to no application. An application's popup menu is an
override-redirect window, which no window manager manages and which therefore never appears in the client list; it is
marked `popup` so the caller can tell it from the manager's own window. A menu grabs the keyboard while it is open, so
a caller that took the manager's answer would refuse every action after the first menu (measured: `settings`).
"""
import ctypes as C
import ctypes.util
import json
import sys


def open_x():
    x = C.CDLL(ctypes.util.find_library('X11'))
    ptr = C.c_void_p
    win = C.c_ulong
    x.XOpenDisplay.argtypes = [C.c_char_p]
    x.XOpenDisplay.restype = ptr
    x.XGetInputFocus.argtypes = [ptr, C.POINTER(win), C.POINTER(C.c_int)]
    x.XFetchName.argtypes = [ptr, win, C.POINTER(ptr)]
    x.XQueryTree.argtypes = [ptr, win, C.POINTER(win), C.POINTER(win), C.POINTER(ptr), C.POINTER(C.c_uint)]
    x.XFree.argtypes = [ptr]
    x.XCloseDisplay.argtypes = [ptr]
    x.XInternAtom.argtypes = [ptr, C.c_char_p, C.c_int]
    x.XInternAtom.restype = win
    x.XGetWindowProperty.argtypes = [ptr, win, win, C.c_long, C.c_long, C.c_int, win, C.POINTER(win), C.POINTER(C.c_int), C.POINTER(C.c_ulong), C.POINTER(C.c_ulong), C.POINTER(ptr)]
    x.XGetAtomName.argtypes = [ptr, win]
    x.XGetAtomName.restype = ptr
    x.XDefaultRootWindow.argtypes = [ptr]
    x.XDefaultRootWindow.restype = win

    class Hint(C.Structure):
        _fields_ = [('name', ptr), ('klass', ptr)]

    x.XGetClassHint.argtypes = [ptr, win, C.POINTER(Hint)]
    return x, ptr, win, Hint


# The EWMH types of a window an application shows over another: a menu, its drop-down, a combo's list or a tooltip.
# GTK makes these override-redirect windows, which the window manager does not manage.
POPUP_TYPES = {
    b'_NET_WM_WINDOW_TYPE_POPUP_MENU', b'_NET_WM_WINDOW_TYPE_DROPDOWN_MENU', b'_NET_WM_WINDOW_TYPE_MENU',
    b'_NET_WM_WINDOW_TYPE_COMBO', b'_NET_WM_WINDOW_TYPE_TOOLTIP',
}


def window_types(x, win, display, window):
    """The window's `_NET_WM_WINDOW_TYPE` atoms by name. A window that declares none answers an empty set."""
    atom = x.XInternAtom(display, b'_NET_WM_WINDOW_TYPE', 1)
    if not atom:
        return set()
    actual_type, actual_format, count, remaining, value = win(), C.c_int(), C.c_ulong(), C.c_ulong(), C.c_void_p()
    if x.XGetWindowProperty(display, window, atom, 0, 32, 0, 33, C.byref(actual_type), C.byref(actual_format), C.byref(count), C.byref(remaining), C.byref(value)) != 0 or not actual_type.value:
        return set()
    names = set()
    if value:
        if actual_format.value == 32:
            for i in range(count.value):
                name = x.XGetAtomName(display, C.cast(value, C.POINTER(C.c_ulong))[i])
                if name:
                    names.add(C.string_at(name))
                    x.XFree(name)
        x.XFree(value)
    return names


def clients_of(x, ptr, win, display):
    """The windows the window manager manages (`_NET_CLIENT_LIST`), or None when the server has no such list.

    A window manager's own windows (Xfwm4's frame, Openbox's focus proxy) are not on that list. None means this
    server cannot say (a bare Xvfb has no window manager): the caller then trusts the focused window, as before.
    """
    root = x.XDefaultRootWindow(display)
    atom = x.XInternAtom(display, b'_NET_CLIENT_LIST', 1)
    if not atom:
        return None
    actual_type, actual_format, count, remaining, value = win(), C.c_int(), C.c_ulong(), C.c_ulong(), ptr()
    if x.XGetWindowProperty(display, root, atom, 0, 1024, 0, 33, C.byref(actual_type), C.byref(actual_format), C.byref(count), C.byref(remaining), C.byref(value)) != 0 or not actual_type.value:
        return None
    ids = set()
    if value:
        if actual_format.value == 32:
            ids = {C.cast(value, C.POINTER(C.c_ulong))[i] for i in range(count.value)}
        x.XFree(value)
    return ids


def in_clients(x, display, window, clients):
    """Whether `window` or one of its ancestors is a client window the manager manages."""
    for _ in range(32):
        if window.value <= 1:
            return False
        if window.value in clients:
            return True
        root, parent, children, count = C.c_ulong(), C.c_ulong(), C.c_void_p(), C.c_uint()
        if not x.XQueryTree(display, window, C.byref(root), C.byref(parent), C.byref(children), C.byref(count)):
            return False
        if children:
            x.XFree(children)
        window = parent
    return False


def focused():
    x, ptr, win, Hint = open_x()
    display = x.XOpenDisplay(None)
    if not display:
        raise RuntimeError('X11 display is not readable')
    try:
        current, revert = win(), C.c_int()
        x.XGetInputFocus(display, C.byref(current), C.byref(revert))
        clients = clients_of(x, ptr, win, display)
        title_atom = x.XInternAtom(display, b'_NET_WM_NAME', 1)
        unnamed = None
        for _ in range(32):
            if current.value <= 1:
                break
            title, hint = ptr(), Hint()
            x.XFetchName(display, current, C.byref(title))
            x.XGetClassHint(display, current, C.byref(hint))
            name = C.string_at(title).decode('utf-8', 'replace') if title else ''
            if title_atom:
                actual_type, actual_format, count, remaining, value = win(), C.c_int(), C.c_ulong(), C.c_ulong(), ptr()
                x.XGetWindowProperty(display, current, title_atom, 0, 1024, 0, 0, C.byref(actual_type), C.byref(actual_format), C.byref(count), C.byref(remaining), C.byref(value))
                if value:
                    if actual_format.value == 8 and count.value:
                        name = C.string_at(value, count.value).decode('utf-8', 'replace')
                    x.XFree(value)
            klass = C.string_at(hint.klass).decode('utf-8', 'replace') if hint.klass else ''
            popup = bool(window_types(x, win, display, current) & POPUP_TYPES)
            # Keyboard input reaches an application only when a window the manager manages has focus: the manager's own
            # window takes no text and its shortcuts are nobody's application. An application's popup menu is not in
            # that list either (no manager manages an override-redirect window), and it does take the keyboard while
            # it is open, so it is read as its application's window. A server with no such list cannot say, and is
            # trusted as before (a bare Xvfb has no window manager).
            application = True if clients is None or popup else in_clients(x, display, current, clients)
            for value in [title, hint.name, hint.klass]:
                if value:
                    x.XFree(value)
            if name:
                found = {'id': str(current.value), 'title': name[:500], 'class': klass[:200] or (unnamed or {}).get('class', ''), 'application': application}
                if popup:
                    found['popup'] = True
                return found
            if klass and unnamed is None:
                unnamed = {'id': str(current.value), 'title': '', 'class': klass[:200], 'application': application}
                if popup:
                    unnamed['popup'] = True
            root, parent, children, count = win(), win(), ptr(), C.c_uint()
            if not x.XQueryTree(display, current, C.byref(root), C.byref(parent), C.byref(children), C.byref(count)):
                break
            if children:
                x.XFree(children)
            current = parent
        if unnamed:
            return unnamed
        raise RuntimeError('no focused application window')
    finally:
        x.XCloseDisplay(display)


def atspi_focused():
    import gi
    gi.require_version('Atspi', '2.0')
    from gi.repository import Atspi
    root = Atspi.get_desktop(0)
    for a in range(root.get_child_count()):
        app = root.get_child_at_index(a)
        for w in range(app.get_child_count()):
            window = app.get_child_at_index(w)
            if window.get_state_set().contains(Atspi.StateType.ACTIVE):
                return {'id': f'{a}/{w}', 'title': window.get_name(), 'class': app.get_name(), 'application': True}
    raise RuntimeError('no active AT-SPI window')


try:
    print(json.dumps(atspi_focused() if '--atspi' in sys.argv else focused()))
except Exception as error:
    print(json.dumps({'error': str(error)}))
