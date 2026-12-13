"""The firmware gate's run check (docs/firmware-engineer.md § the gates), started by firmware.mjs.

    python3 -I firmware-check.py <firmware folder> <config.json>

config: { "modules": [the port's modules], "loops": N }. Answers one JSON object on stdout:
    { "static": [findings], "used": [{gpio, as, file, line}], "after": {gpio: state}, "errors": [findings] }

Two parts, both over the firmware's own code:
- static: every .py is parsed (Python's grammar; MicroPython's is a subset of it for what a firmware writes). A pin
  named by a number (Pin(4), sda=8) is refused: the firmware names pins through board.py. main.py defines setup(),
  loop() and stop(), and its top level runs loop() inside a try whose finally calls stop().
- run: main.py is imported with recording stand-ins for the port's hardware modules (machine, esp32, network ...), its
  setup() is called, loop() N times on a clock that advances without sleeping, then stop(). Every pin the code made is
  recorded with where it was made, and each output's state after stop(). An exception is a finding with its line.
The stand-ins record; they do not simulate the parts (a read answers zeros). MicroPython's own compiler (mpy-cross,
run by firmware.mjs) is the compile check; this is the behaviour check.
"""
import ast
import importlib.util
import json
import os
import sys
import traceback
import types

FOLDER = os.path.abspath(sys.argv[1])
CONFIG = json.load(open(sys.argv[2]))
LOOPS = int(CONFIG.get("loops", 50))
ALLOWED = set(CONFIG.get("modules", []))

static, errors, used = [], [], []
pins_made = {}  # gpio -> the latest object that drives it (a Pin or a PWM)


def rel(path):
    return os.path.relpath(path, FOLDER)


def find(rule, message, severity="error"):
    return {"severity": severity, "rule": rule, "message": message}


# ── static ───────────────────────────────────────────────────────────────────────────────────────────────────

PIN_KWARGS = {"sda", "scl", "sck", "mosi", "miso", "tx", "rx", "cts", "rts", "ws", "sd", "pin", "cs", "dc", "rst", "bck", "data", "clk"}
BUS_CALLS = {"I2C", "SoftI2C", "SPI", "SoftSPI", "UART", "I2S", "ADC", "PWM", "Pin", "Signal", "NeoPixel", "RMT", "TouchPad", "PCNT"}


def callee(node):
    f = node.func
    return f.attr if isinstance(f, ast.Attribute) else f.id if isinstance(f, ast.Name) else None


def literal_int(node):
    return isinstance(node, ast.Constant) and isinstance(node.value, int) and not isinstance(node.value, bool)


files = []
for root, _, names in os.walk(FOLDER):
    if "__pycache__" in root:
        continue
    for n in sorted(names):
        if n.endswith(".py"):
            files.append(os.path.join(root, n))

trees = {}
for path in files:
    try:
        trees[path] = ast.parse(open(path, encoding="utf-8").read(), filename=rel(path))
    except SyntaxError as e:
        static.append(find("syntax", f"{rel(path)}:{e.lineno}: {e.msg}"))

for path, tree in trees.items():
    if rel(path) == "board.py":
        continue
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        name = callee(node)
        if name not in BUS_CALLS:
            continue
        if name == "Pin" and node.args and literal_int(node.args[0]):
            static.append(find("pin-by-number", f"{rel(path)}:{node.lineno}: Pin({node.args[0].value}) names a pin by its number; name it by board.py's constant"))
        for kw in node.keywords:
            if kw.arg in PIN_KWARGS and literal_int(kw.value):
                static.append(find("pin-by-number", f"{rel(path)}:{node.lineno}: {name}({kw.arg}={kw.value.value}) names a pin by its number; name it by board.py's constant"))

main = os.path.join(FOLDER, "main.py")
if main not in trees:
    static.append(find("structure", "the firmware has no main.py (or it does not parse)"))
else:
    tree = trees[main]
    defs = {n.name for n in tree.body if isinstance(n, ast.FunctionDef)}
    for f in ("setup", "loop", "stop"):
        if f not in defs:
            static.append(find("structure", f"main.py defines no {f}(): the firmware is setup(), loop() (one pass, returns) and stop() (every actuator to rest)"))

    def calls(nodes, fname):
        return any(isinstance(n, ast.Call) and callee(n) == fname for b in nodes for n in ast.walk(b))

    guarded = any(isinstance(n, ast.Try) and calls(n.finalbody, "stop") and calls(n.body, "loop") for n in ast.walk(tree) if not isinstance(n, ast.FunctionDef))
    if not guarded:
        static.append(find("structure", "main.py's top level does not run loop() inside a try whose finally calls stop(): an exception or a reset key must leave every actuator at rest"))

# ── the run ──────────────────────────────────────────────────────────────────────────────────────────────────

clock = {"us": 0}


def where():
    """The firmware's own frame that made the call: its file and line."""
    for fr in reversed(traceback.extract_stack()[:-2]):
        if fr.filename.startswith(FOLDER):
            return rel(fr.filename), fr.lineno
    return None, None


def gpio_of(pin):
    if isinstance(pin, FakePin):
        return pin.gpio
    if isinstance(pin, int) and not isinstance(pin, bool):
        return pin
    raise TypeError(f"a pin is a GPIO number or a Pin, not {pin!r}")


def note(gpio, kind):
    f, line = where()
    used.append({"gpio": gpio, "as": kind, "file": f, "line": line})


class FakePin:
    IN, OUT, OPEN_DRAIN, ALT, ALT_OPEN_DRAIN, ANALOG = 1, 3, 7, 2, 6, 4
    PULL_UP, PULL_DOWN, PULL_HOLD = 1, 2, 4
    IRQ_FALLING, IRQ_RISING, IRQ_LOW_LEVEL, IRQ_HIGH_LEVEL = 2, 1, 4, 5
    DRIVE_0, DRIVE_1, DRIVE_2, DRIVE_3 = 0, 1, 2, 3
    WAKE_LOW, WAKE_HIGH = 4, 5

    def __init__(self, id, mode=-1, pull=-1, *, value=None, drive=None, alt=None, hold=None):
        self.gpio = gpio_of(id)
        self.mode, self.level = mode, 0 if value is None else int(bool(value))
        note(self.gpio, "out" if mode in (self.OUT, self.OPEN_DRAIN) else "in")
        if mode in (self.OUT, self.OPEN_DRAIN):
            pins_made[self.gpio] = self

    def init(self, mode=-1, pull=-1, *, value=None, **kw):
        if mode != -1:
            self.mode = mode
            if mode in (self.OUT, self.OPEN_DRAIN):
                pins_made[self.gpio] = self
                note(self.gpio, "out")
        if value is not None:
            self.level = int(bool(value))

    def value(self, v=None):
        if v is None:
            return self.level
        self.level = int(bool(v))
        if self.mode in (self.OUT, self.OPEN_DRAIN):
            pins_made[self.gpio] = self

    __call__ = value

    def on(self):
        self.value(1)

    def off(self):
        self.value(0)

    high, low = on, off

    def irq(self, handler=None, trigger=3, **kw):
        # A pin that wakes the chip from sleep (machine.Pin.irq(..., wake=machine.DEEPSLEEP)): the wake check reads it.
        if kw.get("wake"):
            note(self.gpio, "wake")
        return None

    def toggle(self):
        self.value(1 - self.level)

    def state(self):
        return {"as": "out", "level": self.level}


class FakePWM:
    def __init__(self, dest, freq=None, duty=None, duty_u16=None, duty_ns=None, invert=False):
        pin = dest if isinstance(dest, FakePin) else FakePin(dest)
        self.gpio, self.freq_hz, self.dead = pin.gpio, freq or 0, False
        self.duty_val = duty_u16 if duty_u16 is not None else (duty * 64 if duty is not None else (1 if duty_ns else 0))
        note(self.gpio, "pwm")
        pins_made[self.gpio] = self

    def init(self, freq=None, duty=None, duty_u16=None, duty_ns=None, **kw):
        self.dead = False
        pins_made[self.gpio] = self
        if freq is not None:
            self.freq_hz = freq
        for v in (duty_u16, duty, duty_ns):
            if v is not None:
                self.duty_val = v

    def freq(self, f=None):
        if f is None:
            return self.freq_hz
        self.freq_hz = f

    def _duty(self, v):
        if v is None:
            return self.duty_val
        self.duty_val = v
        self.dead = False

    def duty(self, v=None):
        return self._duty(v)

    def duty_u16(self, v=None):
        return self._duty(v)

    def duty_ns(self, v=None):
        return self._duty(v)

    def deinit(self):
        self.dead = True

    def state(self):
        return {"as": "pwm", "duty": self.duty_val, "deinit": self.dead}


class Bus:
    """I2C, SPI, UART, I2S: the pins it is given are recorded; a read answers zeros, a write is taken."""

    def __init__(self, *a, **kw):
        for k, v in kw.items():
            if k in PIN_KWARGS and v is not None:
                note(gpio_of(v), "bus")

    def init(self, *a, **kw):
        self.__init__(*a, **kw)

    def deinit(self):
        pass

    def scan(self):
        return []

    def readfrom(self, addr, n, *a):
        return bytes(n)

    def readfrom_mem(self, addr, mem, n, *a, **kw):
        return bytes(n)

    def readfrom_into(self, addr, buf, *a):
        pass

    def readfrom_mem_into(self, addr, mem, buf, *a, **kw):
        pass

    def writeto(self, addr, buf, *a):
        return 1

    def writeto_mem(self, addr, mem, buf, *a, **kw):
        pass

    def writevto(self, *a, **kw):
        return 1

    def read(self, n=None, *a):
        return bytes(n or 0)

    def readinto(self, buf, *a):
        return len(buf)

    def write(self, buf, *a):
        return len(buf)

    def write_readinto(self, w, r):
        pass

    def readline(self):
        return None

    def any(self):
        return 0

    def irq(self, *a, **kw):
        return None

    def flush(self):
        pass

    def txdone(self):
        return True

    def start(self):
        pass

    def stop(self):
        pass


class I2S(Bus):
    TX, RX, MONO, STEREO = 0, 1, 0, 1

    def __init__(self, id=0, **kw):
        super().__init__(**kw)

    def shift(self, *a, **kw):
        pass


class UART(Bus):
    INV_TX = INV_RX = INV_RTS = INV_CTS = RTS = CTS = 0

    def __init__(self, id=0, baudrate=115200, **kw):
        super().__init__(**kw)


class SPI(Bus):
    MSB, LSB = 0, 1

    def __init__(self, id=1, *a, **kw):
        super().__init__(**kw)


class I2C(Bus):
    def __init__(self, id=0, *a, **kw):
        super().__init__(**kw)


class ADC:
    ATTN_0DB, ATTN_2_5DB, ATTN_6DB, ATTN_11DB = 0, 1, 2, 3
    WIDTH_9BIT, WIDTH_10BIT, WIDTH_11BIT, WIDTH_12BIT = 0, 1, 2, 3

    def __init__(self, pin, atten=None):
        g = gpio_of(pin)
        note(g, "in")

    def read(self):
        return 0

    def read_u16(self):
        return 0

    def read_uv(self):
        return 0

    def atten(self, a):
        pass

    def width(self, w):
        pass

    def init(self, **kw):
        pass


class Anything:
    """A stand-in object of a port module that this check does not model: calls answer None, attributes answer one."""

    def __init__(self, *a, **kw):
        pass

    def __call__(self, *a, **kw):
        return Anything()

    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        return Anything()

    def __bool__(self):
        return False

    def __int__(self):
        return 0

    __index__ = __int__

    def __float__(self):
        return 0.0

    def __iter__(self):
        return iter(())

    def __len__(self):
        return 0

    def __eq__(self, other):
        return other is None or isinstance(other, Anything)

    def __hash__(self):
        return 0


class Timer(Anything):
    ONE_SHOT, PERIODIC = 0, 1


class WDT(Anything):
    pass


def module(name, **attrs):
    m = types.ModuleType(name)
    m.__getattr__ = lambda attr: Anything()
    for k, v in attrs.items():
        setattr(m, k, v)
    return m


def advance_us(us):
    clock["us"] += int(us)


fake_time = module(
    "time",
    sleep=lambda s: advance_us(s * 1_000_000),
    sleep_ms=lambda ms: advance_us(ms * 1000),
    sleep_us=advance_us,
    ticks_ms=lambda: clock["us"] // 1000,
    ticks_us=lambda: clock["us"],
    ticks_cpu=lambda: clock["us"],
    ticks_diff=lambda a, b: a - b,
    ticks_add=lambda a, b: a + b,
    time=lambda: 1_700_000_000 + clock["us"] // 1_000_000,
    time_ns=lambda: clock["us"] * 1000,
    localtime=lambda *a: (2026, 1, 1, 0, 0, 0, 3, 1),
    gmtime=lambda *a: (2026, 1, 1, 0, 0, 0, 3, 1),
    mktime=lambda t: 1_700_000_000,
)


def deepsleep(ms=0):
    raise SystemExit(f"deepsleep({ms})")


fake_machine = module(
    "machine",
    Pin=FakePin, Signal=FakePin, PWM=FakePWM, I2C=I2C, SoftI2C=I2C, SPI=SPI, SoftSPI=SPI, UART=UART, I2S=I2S, ADC=ADC,
    ADCBlock=Anything, Timer=Timer, WDT=WDT, RTC=Anything, TouchPad=Anything, freq=lambda *a: 240_000_000, reset=lambda: None,
    soft_reset=lambda: None, idle=lambda: advance_us(1000), lightsleep=lambda ms=0: advance_us(ms * 1000), deepsleep=deepsleep,
    unique_id=lambda: b"\x00" * 6, disable_irq=lambda: 0, enable_irq=lambda s=0: None, time_pulse_us=lambda *a, **k: -1,
    bitstream=lambda *a: None, reset_cause=lambda: 1, wake_reason=lambda: 0, PWRON_RESET=1, HARD_RESET=2, WDT_RESET=3,
    DEEPSLEEP_RESET=4, SOFT_RESET=5, PIN_WAKE=2, TIMER_WAKE=4,
)


def const(x):
    return x


def passthrough(f=None, *a, **k):
    return f if callable(f) else (lambda g: g)


fake_micropython = module("micropython", const=const, native=passthrough, viper=passthrough, asm_thumb=passthrough,
                          alloc_emergency_exception_buf=lambda n: None, schedule=lambda f, a: f(a), opt_level=lambda *a: 0,
                          mem_info=lambda *a: None, heap_lock=lambda: 0, heap_unlock=lambda: 0, kbd_intr=lambda c: None)


class FakeNeoPixel(Anything):
    def __init__(self, pin, n, *a, **kw):
        g = gpio_of(pin)
        note(g, "bus")
        self.n, self.buf = n, [(0, 0, 0)] * n

    def __setitem__(self, i, v):
        self.buf[i] = v

    def __getitem__(self, i):
        return self.buf[i]

    def __len__(self):
        return self.n

    def fill(self, v):
        self.buf = [v] * self.n

    def write(self):
        pass


class FrameBuffer:
    MONO_VLSB = MONO_HLSB = MONO_HMSB = RGB565 = GS2_HMSB = GS4_HMSB = GS8 = 0

    def __init__(self, buf, w, h, fmt, stride=None):
        self.w, self.h = w, h

    def __getattr__(self, name):
        return lambda *a, **k: 0


fake_framebuf = module("framebuf", FrameBuffer=FrameBuffer, MONO_VLSB=0, MONO_HLSB=1, MONO_HMSB=2, RGB565=3, GS2_HMSB=4, GS4_HMSB=5, GS8=6)


class WLAN(Anything):
    def isconnected(self):
        return False

    def active(self, *a):
        return False

    def status(self, *a):
        return 0


fake_network = module("network", WLAN=WLAN, STA_IF=0, AP_IF=1, STAT_IDLE=0, STAT_CONNECTING=1, STAT_GOT_IP=3)
fake_gc = module("gc", collect=lambda: None, mem_free=lambda: 200_000, mem_alloc=lambda: 50_000, enable=lambda: None, disable=lambda: None, threshold=lambda *a: 0)

def wake_on(pins, level=0, *a, **k):
    """esp32.wake_on_ext0(pin, level), wake_on_ext1(pins, level), wake_on_gpio(pins, level): each pin wakes the chip."""
    for p in (pins if isinstance(pins, (list, tuple)) else [pins]):
        note(gpio_of(p), "wake")


fake_esp32 = module("esp32", wake_on_ext0=wake_on, wake_on_ext1=wake_on, wake_on_gpio=wake_on, wake_on_touch=lambda *a: None,
                    wake_on_ulp=lambda *a: None, WAKEUP_ALL_LOW=0, WAKEUP_ANY_HIGH=1)

STANDINS = {
    "machine": fake_machine, "micropython": fake_micropython, "time": fake_time, "utime": fake_time,
    "framebuf": fake_framebuf, "neopixel": module("neopixel", NeoPixel=FakeNeoPixel), "network": fake_network, "gc": fake_gc,
    "esp": module("esp"), "esp32": fake_esp32, "bluetooth": module("bluetooth"), "espnow": module("espnow"), "rp2": module("rp2"),
    "aioble": module("aioble"), "onewire": module("onewire"), "ds18x20": module("ds18x20"), "dht": module("dht"),
    "webrepl": module("webrepl"), "ntptime": module("ntptime"), "requests": module("requests"), "mip": module("mip"),
}
# The CPython modules that MicroPython's own of the same name stands for closely enough for one pass of loop().
CPYTHON_SAME = {"math", "cmath", "struct", "json", "sys", "array", "binascii", "collections", "errno", "hashlib", "heapq",
                "io", "random", "re", "select", "socket", "ssl", "os", "builtins", "asyncio", "platform", "deflate", "vfs", "uctypes"}
ALIASES = {"ustruct": "struct", "ujson": "json", "uos": "os", "ucollections": "collections", "urandom": "random",
           "ubinascii": "binascii", "uerrno": "errno", "uselect": "select", "usocket": "socket", "uhashlib": "hashlib",
           "uheapq": "heapq", "uio": "io", "ure": "re", "uasyncio": "asyncio"}

own = {os.path.splitext(os.path.relpath(p, FOLDER))[0].replace(os.sep, ".") for p in files}
own |= {m.split(".", 1)[1] for m in own if m.startswith("lib.")}

import builtins  # noqa: E402


real_import = builtins.__import__
import_findings = set()


def guarded_import(name, globals=None, locals=None, fromlist=(), level=0):
    caller = (globals or {}).get("__file__", "") or ""
    if level == 0 and caller.startswith(FOLDER):
        top = name.split(".")[0]
        if top in own or name in own:
            return real_import(name, globals, locals, fromlist, level)
        if top not in ALLOWED:
            import_findings.add(f"{rel(caller)}: imports {top}, which MicroPython's port does not have (and no file of the firmware is)")
            raise ImportError(f"no module named {top} on this port")
        if top in STANDINS:
            return STANDINS[top]
        if top in ALIASES:
            return real_import(ALIASES[top], globals, locals, fromlist, level)
    return real_import(name, globals, locals, fromlist, level)


after = {}
if main in trees and not [s for s in static if s["rule"] == "syntax"]:
    sys.path[:0] = [FOLDER, os.path.join(FOLDER, "lib")]
    sys.modules.update(STANDINS)
    builtins.__import__ = guarded_import
    stage = "import"
    try:
        spec = importlib.util.spec_from_file_location("main", main)
        fw = importlib.util.module_from_spec(spec)
        sys.modules["main"] = fw
        spec.loader.exec_module(fw)  # __name__ is "main": its top-level run waits for MicroPython's __main__
        stage = "setup()"
        fw.setup()
        for i in range(LOOPS):
            stage = f"loop() pass {i + 1}"
            fw.loop()
            advance_us(10_000)
    except SystemExit as e:
        if not str(e).startswith("deepsleep"):
            errors.append(find("run", f"{stage}: the firmware exited ({e})"))
    except BaseException as e:
        tb = [fr for fr in traceback.extract_tb(e.__traceback__) if fr.filename.startswith(FOLDER)]
        at = f" at {rel(tb[-1].filename)}:{tb[-1].lineno}" if tb else ""
        errors.append(find("run", f"{stage}{at}: {type(e).__name__}: {e}"))
    try:
        if hasattr(fw, "stop"):
            fw.stop()
    except BaseException as e:
        tb = [fr for fr in traceback.extract_tb(e.__traceback__) if fr.filename.startswith(FOLDER)]
        at = f" at {rel(tb[-1].filename)}:{tb[-1].lineno}" if tb else ""
        errors.append(find("stop", f"stop(){at} raised {type(e).__name__}: {e}"))
    builtins.__import__ = real_import
    after = {g: o.state() for g, o in pins_made.items()}

for m in sorted(import_findings):
    errors.append(find("import", m))

print(json.dumps({"static": static, "used": used, "after": after, "errors": errors}))
