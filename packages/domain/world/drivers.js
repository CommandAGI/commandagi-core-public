/**
 * Every protocol commandagi speaks to a device, as data (docs/devices.md § drivers). A channel's format, dialect and
 * transport pick at most one driver; a driver runs either in the page (WebSerial, Web Bluetooth, media capture) or in
 * the local host (TCP, UDP, LAN HTTP and OS input, which a browser cannot reach). There is no per-family device type:
 * a CNC, a laser, a printer, an arm, a drone, a phone, a camera and a computer are all devices with channels. This
 * table is the only list of protocols.
 *
 * status: implemented (code exists) | planned (listed so that the UI can say so; binding is refused)
 * verified: how far tests or people have exercised the implementation — none | loopback (against a software fake of
 *   the protocol) | bench (real device, no load) | hardware (real device, real work). No entry claims more than what
 *   was actually done.
 * arming: true — the session opens disarmed and a grant holder arms it for the exact unit (machines that move, a
 *   computer's input). grant: 'send' — no arming: the host checks the actor's standing grant for that verb on every input (a
 *   terminal: holding a grant is enough to type).
 */
import { CENTAUR_JOINTS } from './protocols/centaur-link.js';
import { PLANE_MODES, COPTER_MODES } from './protocols/mavlink.js';
import { isSafingCommand } from './safing.js';
/** A Chrome the person started with --remote-debugging-port on this computer, and the tab they pick. */
/** A serial bus or G-code controller a page driver opens in the browser, or the local host holds on a port of this computer when one is named
 *  (local-host/devices.mjs HOST_SERIAL_DRIVERS): the same driver code over Node's serial port, for a browser whose Web
 *  Serial cannot read the adapter. Empty: the browser asks for the port. */
const SERIAL_PORT_CONFIG = [{ key: 'path', label: 'serial port of this computer (the host holds it; empty: choose it in the browser)', choices: true }];
const CDP_CONFIG = [{ key: 'port', label: 'remote debugging port (chrome --remote-debugging-port)', type: 'number', default: 9222 }, { key: 'tab', label: 'tab (id, or part of its title or address)', choices: true }];
/**
 * Devices on this network that dial in to the local host over HTTP(S) with a key the person provisioned them with
 * (local-host/drivers/lan-relay.mjs): the ESP32-CAM and the ESP32 arm, firmware unchanged. The key is a secret.
 */
const LAN_CONFIG = [{ key: 'key', label: 'device key (the one the device was provisioned with, 16+ characters)', secret: true }, { key: 'port', label: 'port this host listens on for the device', type: 'number', default: 8787 }, { key: 'tls', label: 'tls: self-signed (the firmware needs TLS) or none', default: 'self-signed' }];
/**
 * An autopilot's MAVLink over UDP: listen for it (no address; mavlink-router or SITL sends to this host) or send to it
 * (an address; a mavlink-router UDP server endpoint). Listening on a network address takes devices.lanListener.
 * `signingKey` names the key in the host's secret store, never holds it.
 */
const MAVLINK_CONFIG = [{ key: 'host', label: 'vehicle address (blank: listen for it)', placeholder: 'listen' }, { key: 'port', label: 'UDP port (listening: this host\'s; else the vehicle\'s)', type: 'number', default: 14550 }, { key: 'bind', label: 'listen address (blank: every network of this computer)', placeholder: '0.0.0.0' }, { key: 'sysid', label: 'vehicle system id (MAV_SYSID)', type: 'number', default: 1 }, { key: 'signingKey', label: 'signing key: its name in this host\'s secret store (blank: unsigned, any computer that reaches the port can command the aircraft)', placeholder: 'unsigned' }, { key: 'linkId', label: 'signing link id of this host', type: 'number', default: 0 }];
export const DRIVERS = Object.freeze([
    // Fabricators: line-oriented G-code over serial or TCP (one command in flight, ok/error acks, realtime bytes).
    { id: 'grbl-serial', label: 'GRBL 1.1 (USB serial)', format: 'gcode-chat', dialect: 'grbl', transport: 'serial', runs: 'page', status: 'implemented', verified: 'loopback', config: SERIAL_PORT_CONFIG },
    { id: 'grbl-tcp', label: 'FluidNC / grblHAL (telnet, TCP 23)', format: 'gcode-chat', dialect: 'grbl', transport: 'tcp', runs: 'host', status: 'implemented', verified: 'loopback', config: [{ key: 'host', label: 'controller address' }, { key: 'port', label: 'TCP port', type: 'number', default: 23 }] },
    { id: 'marlin-serial', label: 'Marlin (USB serial)', format: 'gcode-chat', dialect: 'marlin', transport: 'serial', runs: 'page', status: 'implemented', verified: 'loopback', config: SERIAL_PORT_CONFIG },
    { id: 'smoothie-serial', label: 'Smoothieware (USB serial)', format: 'gcode-chat', dialect: 'smoothie', transport: 'serial', runs: 'page', status: 'implemented', verified: 'loopback', config: [{ key: 'tool', label: 'fitted tool: laser, spindle or fdm' }, { key: 'laserMaxS', label: 'laser_module_maximum_s_value (laser only)', type: 'number', default: 1 }, ...SERIAL_PORT_CONFIG] },
    { id: 'linuxcnc-rsh', label: 'LinuxCNC 2.9 linuxcncrsh (TCP 5007)', format: 'linuxcnc-rsh', transport: 'tcp', runs: 'host', status: 'implemented', verified: 'loopback', config: [{ key: 'host', label: 'linuxcncrsh address', default: '127.0.0.1' }, { key: 'port', label: 'TCP port', type: 'number', default: 5007 }, { key: 'password', label: 'connect password', secret: true, default: 'EMC' }, { key: 'enablePassword', label: 'enable password', secret: true, default: 'EMCTOO' }, { key: 'programDir', label: 'program directory LinuxCNC can read (absolute path on this host)' }, { key: 'rotary', label: 'rotary axes the machine has (A, B, C; blank for none)', placeholder: 'none' }] },
    // Fabricators behind a print server: jobs, not lines (upload, start, pause, resume, cancel, home, setpoints).
    { id: 'octoprint-http', arming: true, label: 'OctoPrint 1.x (HTTP)', format: 'print-job', dialect: 'octoprint', transport: 'http', runs: 'host', config: [{ key: 'host', label: 'address (host name, IP or http:// URL)', placeholder: 'octopi.local' }, { key: 'port', label: 'port', type: 'number', placeholder: '80' }, { key: 'apiKey', label: 'API key', secret: true }], status: 'implemented', verified: 'loopback' },
    { id: 'moonraker-http', arming: true, label: 'Klipper via Moonraker (HTTP)', format: 'print-job', dialect: 'moonraker', transport: 'http', runs: 'host', config: [{ key: 'host', label: 'address (host name, IP or http:// URL)', placeholder: 'mainsail.local' }, { key: 'port', label: 'port', type: 'number', placeholder: '7125' }, { key: 'apiKey', label: 'API key (blank for a trusted client)', secret: true }, { key: 'laser', label: 'laser pin object (output_pin <name> or pwm_tool <name>; blank for none)', placeholder: 'none' }], status: 'implemented', verified: 'loopback' },
    { id: 'prusalink-http', arming: true, label: 'PrusaLink (HTTP, digest)', format: 'print-job', dialect: 'prusalink', transport: 'http', runs: 'host', config: [{ key: 'host', label: 'address (host name, IP or http:// URL)', placeholder: 'prusa-mk4.local' }, { key: 'port', label: 'port', type: 'number', placeholder: '80' }, { key: 'username', label: 'user (maker on MK4 / XL / MINI)', default: 'maker' }, { key: 'password', label: 'password', secret: true }, { key: 'apiKey', label: 'or API key (instead of the password)', secret: true }, { key: 'line', label: 'line: buddy (MK4 / XL / MINI) or prusalink-python (MK3 + Pi); blank reads it from the login realm', placeholder: 'from the realm' }, { key: 'storage', label: 'storage (blank: usb on Buddy, local on the Python line)', placeholder: 'usb' }], status: 'implemented', verified: 'loopback' },
    { id: 'repetier-http', arming: true, label: 'Repetier-Server (HTTP)', format: 'print-job', dialect: 'repetier', transport: 'http', runs: 'host', config: [{ key: 'host', label: 'address (host name, IP or http:// URL)', placeholder: 'repetier.local' }, { key: 'port', label: 'port', type: 'number', placeholder: '3344' }, { key: 'slug', label: 'printer slug' }, { key: 'apiKey', label: 'API key', secret: true }], status: 'implemented', verified: 'loopback' },
    { id: 'duet-http', arming: true, label: 'Duet / RepRapFirmware 3.1+ (HTTP: rr_* standalone, machine/* SBC)', format: 'print-job', dialect: 'rrf', transport: 'http', runs: 'host', config: [{ key: 'host', label: 'address (host name, IP or http:// URL)', placeholder: 'duet.local' }, { key: 'port', label: 'port', type: 'number', placeholder: '80' }, { key: 'password', label: 'board password (M551; reprap if never set)', secret: true }, { key: 'mode', label: 'standalone, sbc (a Raspberry Pi runs DSF) or blank to detect', placeholder: 'detect' }, { key: 'laserMaxS', label: 'laser full-power S (M452 R)', type: 'number', placeholder: '255' }], status: 'implemented', verified: 'loopback' },
    // Arms and other servo buses.
    { id: 'feetech-sts-serial', arming: true, label: 'Feetech STS/SCS servo bus (SO-100/101)', format: 'servo-bus', dialect: 'feetech-sts', transport: 'serial', runs: 'page', status: 'implemented', verified: 'loopback', config: SERIAL_PORT_CONFIG },
    { id: 'dynamixel2-serial', arming: true, label: 'Dynamixel Protocol 2.0 (Koch, WidowX)', format: 'servo-bus', dialect: 'dynamixel-2', transport: 'serial', runs: 'page', status: 'implemented', verified: 'loopback', config: SERIAL_PORT_CONFIG },
    // Toy camera drones through an ESP32 serial↔UDP link ("DL" framing, WIFI_8K / E99 sticks at 25 Hz).
    { id: 'wifi8k-drone', arming: true, label: 'WIFI_8K / E99 drone via ESP32 link', format: 'drone-rc', dialect: 'wifi8k', transport: 'serial', runs: 'page', status: 'implemented', verified: 'loopback',
        config: [{ key: 'ssid', label: 'drone Wi-Fi name (WIFI_8K…)' }, { key: 'password', label: 'drone Wi-Fi password (usually none)', secret: true }, { key: 'ip', label: 'drone address', default: '192.168.1.1' }, { key: 'port', label: 'drone UDP port', type: 'number', default: 7099 }] },
    // Phones: a BLE HID relay (ESP32) is a mouse and keyboard the phone trusts.
    { id: 'ble-hid-relay', arming: true, label: 'BLE HID relay (ESP32)', format: 'hid-control', transport: 'ble', runs: 'page', status: 'implemented', verified: 'loopback' },
    // Computers: OS input, a browser tab over the Chrome DevTools Protocol, screen, camera and microphone.
    // computer and cdp-tab drive a computer: the session opens disarmed and a grant holder arms it for the exact unit.
    // computer is this computer's screen, keyboard, pointer and screen overlay in one channel (docs/computer-use.md).
    { id: 'computer', label: 'this computer: screen, keyboard, pointer and screen overlay (local host)', format: 'computer-use', transport: 'computer', runs: 'host', status: 'implemented', verified: 'loopback', arming: true,
        config: [{ key: 'monitor', label: 'monitor the frames show (primary, a number, or all)', placeholder: 'primary' }, { key: 'maxEdge', label: 'longest edge of a frame, pixels', type: 'number', default: 1280 }, { key: 'overlay', label: 'screen overlay for this run: on or off (blank: settings computer.overlay)', placeholder: 'off' }] },
    // An iPhone or iPad on this computer's USB, through WebDriverAgent forwarded by go-ios (docs/ios-control.md).
    { id: 'ios-wda', label: 'iPhone or iPad (WebDriverAgent over USB, local host)', format: 'computer-use', transport: 'wda', runs: 'host', status: 'implemented', verified: 'loopback', arming: true,
        config: [{ key: 'address', label: 'WebDriverAgent address (ios forward 8100 8100)', placeholder: 'http://127.0.0.1:8100' }, { key: 'maxEdge', label: 'longest edge of a frame, pixels', type: 'number', default: 1280 }] },
    // An Android phone, tablet or emulator through adb (USB debugging or adb over TCP; docs/android-control.md).
    { id: 'android-adb', label: 'Android phone or emulator (adb, local host)', format: 'computer-use', transport: 'adb', runs: 'host', status: 'implemented', verified: 'loopback', arming: true,
        config: [{ key: 'serial', label: 'device serial (adb devices; blank: the only device attached)', placeholder: 'emulator-5554' }, { key: 'maxEdge', label: 'longest edge of a frame, pixels', type: 'number', default: 1280 }] },
    // A simulated computer on computaco (docs/providers/computaco.md): the computer-use verbs on a ComputerWorld
    // desktop or phone, placed on the computaco accounts this host holds. `simulation: true`: it binds only in a
    // simulation run (SIMULATORS computer-sim), never in a physical one, whatever transport a definition names.
    // Aircraft of a scene (a design's, or a world's twin's; local-host/drivers/flight-sim.mjs; domain/world/sim-flight.js): the airframe's
    // own channels, and its MAVLink channels flown by the scene's simulated autopilot through the MAVLink host drivers
    // in place of UDP. `simulation: true`: it binds only in a simulated run, never to hardware.
    { id: 'flight-sim', simulation: true, arming: true, label: 'flight simulator (the scene\'s 6-DOF airframe, and its simulated autopilot on MAVLink)', format: 'flight-state', transport: 'simulation', runs: 'host', status: 'implemented', verified: 'none', config: [{ key: 'speed', label: 'time scale (simulated seconds per wall second)', type: 'number', default: 1 }] },
    { id: 'computaco', simulation: true, label: 'simulated computer (computaco: a ComputerWorld desktop or phone)', format: 'computer-use', transport: 'computaco', runs: 'host', status: 'implemented', verified: 'loopback', arming: true,
        config: [{ key: 'platform', label: 'system it is drawn as: macos, windows, ubuntu, ios or android', placeholder: 'ubuntu' }, { key: 'seed', label: 'seed (a run is a pure function of world, seed and actions)', type: 'number', default: 1 }, { key: 'launch', label: 'an application it starts with: <kind> [file] (blank: the desktop alone)', placeholder: 'editor /home/ada/notes.txt' }] },
    // A phone's cellular network as a path out (docs/sources.md § fetch paths): requests bound to its USB tether's
    // interface leave from the carrier's address. Verified against a stand-in interface and server, not a phone.
    { id: 'usb-tether', grant: 'send', label: 'phone network through USB tethering (local host)', format: 'http-fetch', transport: 'usb-tether', runs: 'host', status: 'implemented', verified: 'loopback', config: [{ key: 'iface', label: 'the tether\'s network interface on this computer (ip link: usb0, rndis0, enx…)', placeholder: 'usb0' }] },
    { id: 'cdp-tab', label: 'browser tab (Chrome DevTools Protocol)', format: 'cdp', transport: 'cdp', runs: 'host', status: 'implemented', verified: 'loopback', arming: true, config: CDP_CONFIG },
    { id: 'cdp-screencast', label: 'browser tab video (CDP screencast)', format: 'video', transport: 'cdp', runs: 'host', status: 'implemented', verified: 'loopback', config: CDP_CONFIG },
    // A terminal on this computer: the person's shell on a pseudo-terminal (old commandagi's VM-runtime PTY, pty_term.py),
    // started in the open project. Its output is the channel's bytes; the host records its input as commands.
    { id: 'pty-shell', grant: 'send', label: 'shell (a terminal on this computer, local host)', format: 'shell', transport: 'pty', runs: 'host', status: 'implemented', verified: 'loopback' },
    // An ephemeral cloud computer's shell (local-host/drivers/cloud-shell.mjs, docs/compute.md § an ephemeral cloud
    // terminal): each session is a computer the platform starts for the account and releases when the session ends.
    // The config is its declared policy: the machine class, the idle end with no connection, the cost bound.
    { id: 'cloud-shell', grant: 'send', label: 'shell of an ephemeral cloud computer (the platform starts one per terminal and releases it when the terminal ends)', format: 'shell', transport: 'cloud', runs: 'host', status: 'implemented', verified: 'loopback',
        config: [{ key: 'machine', label: 'machine class (the platform\'s: vm.cpu-2, vm.cpu-4, vm.cpu-8)', default: 'vm.cpu-2' }, { key: 'idleMinutes', label: 'minutes with no connection before it ends', type: 'number', default: 10 }, { key: 'maxUsd', label: 'cost bound (USD): it ends when its time at the class\'s price reaches this', type: 'number', default: 1 }] },
    // A notebook's kernel on this computer (old commandagi's notebook cells run by python3 on a computer, source on
    // stdin): one python3 per session keeps the namespace between cells; a cell is a command, its outputs a reply.
    { id: 'python-kernel', grant: 'send', label: 'Python kernel (a notebook on this computer, local host)', format: 'kernel', dialect: 'python', transport: 'process', runs: 'host', status: 'implemented', verified: 'loopback' },
    { id: 'display-capture', label: 'screen capture (this screen, browser)', format: 'video', transport: 'display-capture', runs: 'page', status: 'implemented', verified: 'none' },
    { id: 'uvc-camera', label: 'USB camera (UVC, browser)', format: 'video', transport: 'usb-video', runs: 'page', status: 'implemented', verified: 'none' },
    { id: 'microphone', label: 'microphone (browser)', format: 'audio', transport: 'microphone', runs: 'page', status: 'implemented', verified: 'none' },
    // A pick and place station run from OpenPnP, which has no remote control API: the job reaches it as files it opens.
    // This hands the files over (world/openpnp.js writes them); it starts nothing and moves nothing (protocols/pickplace.js).
    { id: 'openpnp-files', grant: 'send', label: 'OpenPnP job hand-off (files in a folder on this computer, local host)', format: 'pick-place-job', dialect: 'openpnp', transport: 'files', runs: 'host', status: 'implemented', verified: 'loopback', config: [{ key: 'dir', label: 'folder OpenPnP jobs are kept in (an absolute path inside your home folder that already exists)' }] },
    // Networked arms with their own controller: the driver uses the vendor's TCP protocol, not a servo bus.
    { id: 'xarm-tcp', arming: true, label: 'UFACTORY xArm / Lite 6 controller (xArm SDK protocol, TCP 502)', format: 'xarm-sdk', transport: 'tcp', runs: 'host', status: 'implemented', verified: 'loopback', config: [{ key: 'host', label: 'control box address' }, { key: 'port', label: 'TCP port', type: 'number', default: 502 }] },
    // Devices that poll for control (old commandagi's GET /v1/streams/:sid/:did/control): the ESP32 SO-101 arm, firmware
    // unchanged, provisioned with this host's LAN address; it takes one normalized action per poll (world/embodiments.js).
    // The local host serves the polling routes, never a page.
    { id: 'host-relay', arming: true, label: 'CommandAGI ESP32 arm polling this host for control (LAN HTTP)', format: 'robot-ctrl', transport: 'relay', runs: 'host', status: 'implemented', verified: 'loopback', config: LAN_CONFIG },
    { id: 'eeg-tcp', label: 'CommandAGI EEG acquisition (read-only Ethernet)', format: 'eeg', transport: 'tcp', runs: 'host', status: 'implemented', verified: 'loopback', config: [{ key: 'host', label: 'acquisition controller address' }, { key: 'port', label: 'TCP port', type: 'number', default: 9750 }] },
    // The Centaur's leg bridge (a Teensy 4.1) over USB serial, held by the local host on the Jetson (local-host/drivers/
    // centaur-link.mjs; protocols/centaur-link.js). Verified against the bridge firmware's own logic built for this
    // computer, and fakes at the byte edge; never on a Teensy or a motor.
    { id: 'centaur-link-serial', arming: true, label: 'CommandAGI Centaur leg bridge (Teensy 4.1 link over USB, from the Jetson)', format: 'centaur-link', transport: 'serial', runs: 'host', status: 'implemented', verified: 'loopback', config: [{ key: 'path', label: 'serial port of the leg bridge (e.g. /dev/ttyACM0)' }] },
    // A value no device measures and a principal declares (adapters/drivers/declared.js): the payload a Centaur's hands
    // hold, which its legs' support table reads (docs/devices.md § support). Nothing to reach, so loopback is all it can be.
    { id: 'declared-value', label: 'a value a principal declares (no device: the declaration is recorded as the channel\'s state)', format: 'json-records', dialect: 'declared', transport: 'declared', runs: 'host', status: 'implemented', verified: 'loopback' },
    // Centaur-002's sealed leg state (local-host/drivers/centaur-link-sealed.mjs). No firmware speaks it yet: verified
    // against a simulated sealing bridge only.
    { id: 'centaur-link-sealed-serial', label: 'CommandAGI Centaur-002 sealed leg and wheel state (leg bridge over USB, from the Jetson)', format: 'state', dialect: 'centaur-link', transport: 'serial', runs: 'host', status: 'implemented', verified: 'loopback', config: [{ key: 'path', label: 'serial port of the bridge\'s sealing MCU (e.g. /dev/ttyACM1)' }] },
    // The DeskAssistant's body port (the UpperBody-001 base board's USB port 1: e-stop, rails, lamp, LED, amplifier),
    // in a page or on this host on a named port (adapters/drivers/deskassistant-body-serial.js). Verified against a fake
    // of the firmware's lines and the firmware's own lamp cap built for this computer; never on a board.
    { id: 'deskassistant-body-serial', arming: true, label: 'CommandAGI DeskAssistant body port (JSON lines over USB serial)', format: 'json-records', dialect: 'deskassistant-body', transport: 'serial', runs: 'page', status: 'implemented', verified: 'loopback', config: SERIAL_PORT_CONFIG },
    // Planned: channels that CommandAGI's own products declare (docs/devices.md § CommandAGI products) and that no code
    // speaks yet. Each row lets the UI say so; binding is refused, and none has a commissioning checklist until it is built.
    { id: 'audio-out', grant: 'send', label: 'speaker (audio out of this computer, browser)', format: 'audio', transport: 'audio-out', runs: 'page', status: 'planned', verified: 'none' },
    // The camera's speaker, on the socket its sealed channels hold (local-host/drivers/host-wire-speaker.mjs): a
    // command names a clip by a data: or http(s) URL, and the host records it with the clip's digest. Its stream keeps
    // records (what was sent and what the device says it played), not sound. Verified against a simulated camera; no
    // firmware plays a clip yet.
    { id: 'host-wire-speaker', grant: 'send', label: 'device speaker on the realtime socket (play_audio; CommandAGI-Cam-002)', format: 'json-records', transport: 'host-wire', runs: 'host', status: 'implemented', verified: 'loopback', config: LAN_CONFIG },
    // The shop's instruments (worlds/fleet in user-commandagi's Drive; commissioning/plans/electronics-bench.md,
    // resin-printer.md, label-printer.md). One SCPI driver serves the supply, the scope and the generator; the resin
    // printer speaks SDCP; the iron's live data is read-only over BLE; the label printer takes Brother's published
    // raster commands, held to the reference's own examples. The analyzer stays planned: gRPC to Logic 2 is a
    // dependency the core packages may not take, and the software it talks to is not here.
    { id: 'scpi-tcp', arming: true, label: 'SCPI instrument over LAN (raw socket: RIGOL 5555, Siglent 5025)', format: 'scpi', transport: 'tcp', runs: 'host', status: 'implemented', verified: 'loopback', config: [{ key: 'host', label: 'instrument address' }, { key: 'port', label: 'TCP port (RIGOL 5555, Siglent 5025)', type: 'number', default: 5555 }] },
    // A machine cell's controllers (docs/devices.md § MTConnect, § OPC UA). MTConnect is read only: an agent's HTTP
    // documents, no command at all. OPC UA's client is node-opcua, a dependency the core packages may not take, so its
    // module is the non-core package packages/runtime/opcua-client.
    { id: 'mtconnect-http', readOnly: true, label: 'MTConnect agent (HTTP, read only: ANSI/MTC1.4)', format: 'mtconnect', transport: 'http', runs: 'host', status: 'implemented', verified: 'loopback', config: [{ key: 'url', label: 'agent address (http://host:5000)', placeholder: 'http://agent.local:5000' }, { key: 'device', label: 'device on the agent: its name or uuid (blank: the channel\'s, else the agent\'s only one)', placeholder: 'the channel\'s' }, { key: 'intervalMs', label: 'read every (ms)', type: 'number', default: 1000 }] },
    { id: 'opcua-tcp', arming: true, label: 'OPC UA server (IEC 62541, opc.tcp): read, subscribe; write and call methods when armed', format: 'opc-ua', transport: 'opc-tcp', runs: 'host', status: 'implemented', verified: 'loopback', config: [{ key: 'endpoint', label: 'endpoint (opc.tcp://host:4840/path)', placeholder: 'opc.tcp://controller.local:4840' }, { key: 'securityMode', label: 'security mode: None, Sign or SignAndEncrypt', default: 'None' }, { key: 'securityPolicy', label: 'security policy: None, Basic256Sha256, Aes128_Sha256_RsaOaep or Aes256_Sha256_RsaPss', default: 'None' }, { key: 'username', label: 'user (blank: anonymous)', placeholder: 'anonymous' }, { key: 'password', label: 'password', secret: true }] },
    { id: 'saleae-logic2', grant: 'send', label: 'Saleae Logic 2 automation API (gRPC on the computer that runs Logic 2)', format: 'saleae-automation', transport: 'grpc', runs: 'host', status: 'planned', verified: 'none' },
    // Robots with their makers' own controllers (docs/devices.md § robots on their makers' protocols). Each is verified
    // against a software fake of its documented protocol only: no robot has been reached.
    // A ROS 2 robot's topics through rosbridge (the rosbridge v2 protocol over WebSocket) on a computer that runs ROS 2.
    { id: 'ros2-rosbridge', arming: true, label: 'ROS 2 mobile base through rosbridge (geometry_msgs/Twist on cmd_vel, sensor_msgs/JointState; Clearpath Jackal J100)', format: 'ros2-base', transport: 'rosbridge', runs: 'host', status: 'implemented', verified: 'loopback', config: [{ key: 'url', label: 'rosbridge address (ws://host:9090)', placeholder: 'ws://192.168.131.1:9090' }, { key: 'namespace', label: 'robot namespace (the Clearpath serial, j100_xxxx; blank: none)', placeholder: 'j100_0000' }] },
    // Unitree SDK2's low-level DDS topics (rt/lowcmd, rt/lowstate) as the ROS 2 messages unitree_ros2 builds from the same
    // IDL, reached through rosbridge on a ROS 2 computer of the robot's network (no DDS participant runs in this host).
    { id: 'unitree-sdk2-rosbridge', arming: true, label: 'Unitree SDK2 low level (unitree_go: Go2; unitree_hg: G1) LowCmd and LowState, through rosbridge on a ROS 2 computer of the robot\'s network', format: 'unitree-sdk2', transport: 'rosbridge', runs: 'host', status: 'implemented', verified: 'loopback', config: [{ key: 'url', label: 'rosbridge address (ws://host:9090)', placeholder: 'ws://192.168.123.99:9090' }] },
    { id: 'ur-rtde', arming: true, label: 'Universal Robots e-Series (RTDE on TCP 30004 for state; URScript on the secondary interface, TCP 30002)', format: 'ur-rtde', transport: 'tcp', runs: 'host', status: 'implemented', verified: 'loopback', config: [{ key: 'host', label: 'controller address' }, { key: 'rtdePort', label: 'RTDE port', type: 'number', default: 30004 }, { key: 'scriptPort', label: 'secondary interface port', type: 'number', default: 30002 }, { key: 'dashboardPort', label: 'Dashboard Server port (torque off: power off)', type: 'number', default: 29999 }] },
    { id: 'franka-fci', arming: true, label: 'Franka Research 3 (FCI: libfranka\'s protocol, commands on TCP 1337, the 1 kHz state and command on UDP)', format: 'franka-fci', transport: 'fci', runs: 'host', status: 'implemented', verified: 'loopback', config: [{ key: 'host', label: 'Control unit address (FCI enabled in Desk)' }] },
    // A robot controller that no host driver speaks yet: planned (a binding is refused) and nothing is commissioned.
    { id: 'robot-tcp-json', arming: true, label: 'robot controller over TCP (JSON records; no driver yet)', format: 'json-records', transport: 'tcp', runs: 'host', status: 'planned', verified: 'none' },
    // The Unitree G1's sensors beside its low-level joints channel (global/devices/unitree-g1): its pelvis IMU and its
    // battery's BMS (both in LowState), its head's RealSense D435i and its Livox MID-360. Simulated runs step them; no
    // host driver reads them from a robot yet.
    { id: 'unitree-hg-imu', label: 'Unitree G1 pelvis IMU (LowState imu_state; no driver yet)', format: 'unitree-hg-imu', runs: 'host', status: 'planned', verified: 'none' },
    { id: 'unitree-hg-bms', label: 'Unitree G1 battery (LowState BMS; no driver yet)', format: 'unitree-hg-bms', runs: 'host', status: 'planned', verified: 'none' },
    { id: 'realsense-color', label: 'Intel RealSense D435i colour (librealsense; no driver yet)', format: 'rgb8', runs: 'host', status: 'planned', verified: 'none' },
    { id: 'realsense-depth', label: 'Intel RealSense D435i depth (librealsense; no driver yet)', format: 'z16', runs: 'host', status: 'planned', verified: 'none' },
    { id: 'livox-mid360', label: 'Livox MID-360 point cloud (Livox SDK2; no driver yet)', format: 'livox-mid360', runs: 'host', status: 'planned', verified: 'none' },
    // A KUKA or ABB controller runs programs in its maker's language (docs/formats.md § robot programs): a planned motion
    // is written as one (export_robot_program), and a person or an agent takes the file to the controller. No host driver
    // sends a program or reads the controller over these links yet, so the rows are planned.
    { id: 'kuka-krl', arming: true, label: 'KUKA KR C4 / KR C5 controller (KRL programs: .src and .dat)', format: 'krl', transport: 'tcp', runs: 'host', status: 'planned', verified: 'none' },
    { id: 'abb-rapid', arming: true, label: 'ABB IRC5 / OmniCore controller (RAPID program modules: .mod)', format: 'rapid', transport: 'tcp', runs: 'host', status: 'planned', verified: 'none' },
    // A robot imported from its model (robot-import.mjs) declares its joints and no link to a controller: the row of a channel
    // that names no transport. Nothing speaks it, so a binding is refused until the definition names the robot's real link.
    { id: 'robot-model-json', arming: true, label: 'robot joints from an imported model (JSON records; no link to a controller named)', format: 'json-records', runs: 'host', status: 'planned', verified: 'none' },
    // Read-only: nothing heats or sets an iron that no person holds. The page reads its live data; there is no send.
    { id: 'ironos-ble', readOnly: true, label: 'IronOS soldering iron live data (Pinecil V2, Bluetooth LE, read-only)', format: 'state', dialect: 'ironos', transport: 'ble', runs: 'page', status: 'implemented', verified: 'loopback' },
    // SDCP starts a file already on the printer (a sliced file is not an uploadable program), so this row's channel
    // takes no `run` (programs: false; the devices view's twin leaves it out).
    { id: 'sdcp-websocket', arming: true, programs: false, label: 'SDCP resin printer (ChituBox Smart Device Control Protocol, WebSocket on TCP 3030)', format: 'print-job', dialect: 'sdcp', transport: 'websocket', runs: 'host', status: 'implemented', verified: 'loopback', config: [{ key: 'host', label: 'printer address' }, { key: 'port', label: 'TCP port (3030)', type: 'number', default: 3030 }, { key: 'mainboard', label: 'MainboardID (blank: the driver asks the printer by UDP discovery)' }] },
    // A job prints one label (or copies) from lines of text, laid out on the media the printer's own status reports; the
    // printer's status frame, never a reply, says the label is done. Printing feeds and cuts, so it is armed.
    { id: 'brother-ql-tcp', arming: true, grant: 'send', label: 'Brother QL label printer (raster commands, raw TCP 9100)', format: 'brother-ql-raster', transport: 'tcp', runs: 'host', status: 'implemented', verified: 'loopback', config: [{ key: 'host', label: 'printer address' }, { key: 'port', label: 'TCP port (9100)', type: 'number', default: 9100 }] },
    // A camera's microphone that posts its clips to the LAN listener this host serves (local-host/drivers/
    // lan-audio-push.mjs). The channel's one file keeps the clips whole; verified at the HTTP edge, against a fake
    // camera that posts the URL and clip the firmware's own source composes (tests/workbench/audio-push.test.mjs).
    { id: 'lan-audio-push', label: 'network camera microphone posting WAV clips to this host (CommandAGI-Cam-002)', format: 'audio', transport: 'audio-push', runs: 'host', status: 'implemented', verified: 'loopback', config: [...LAN_CONFIG, { key: 'intervalMs', label: 'the pace this host asks the camera for (ms)', type: 'number', default: 1000 }] },
    // Channels the device seals itself (docs/integrity.md), on the realtime socket it dials (the cloud's wire,
    // local-host/drivers/host-wire.mjs): the driver keeps a group of lines and frames only when it extends the file, byte
    // for byte, and otherwise tells the device where the files stand. Verified against a simulated sealing camera only.
    { id: 'host-wire-sealed-frames', label: 'device-sealed JPEG frames on the realtime socket (CommandAGI-Cam-002, -003)', format: 'video', transport: 'host-wire', runs: 'host', status: 'implemented', verified: 'loopback', config: [...LAN_CONFIG, { key: 'intervalMs', label: 'one frame every (ms)', type: 'number', default: 1000 }, { key: 'answerMs', label: 'how long a frame request waits for the device (ms)', type: 'number', default: 10000 }] },
    { id: 'host-wire-sealed-index', label: 'device-sealed frame index on the realtime socket (CommandAGI-Cam-002, -003)', format: 'byte-ranges', transport: 'host-wire', runs: 'host', status: 'implemented', verified: 'loopback', config: LAN_CONFIG },
    { id: 'host-wire-sealed-state', label: 'device-sealed status on the realtime socket (CommandAGI-Cam-003)', format: 'state', transport: 'host-wire', runs: 'host', status: 'implemented', verified: 'loopback', config: LAN_CONFIG },
    // The camera's firmware channel on the same socket (local-host/drivers/host-wire-firmware.mjs), recorded by the host.
    // grant 'send', no arming: an update moves nothing, the device checks the image's digest and its bootloader takes
    // back an image that does not confirm. Verified against a simulated camera only; no real camera has taken an update.
    { id: 'host-wire-firmware', grant: 'send', label: 'camera firmware updates on the realtime socket (CommandAGI-Cam-002, -003; two OTA slots)', format: 'firmware', transport: 'host-wire', runs: 'host', status: 'implemented', verified: 'loopback', config: [{ ...LAN_CONFIG[0], label: 'device key (blank: the socket another channel of this unit already holds)' }, ...LAN_CONFIG.slice(1)] },
    // CommandAGI-Assistant-001-Home's drive controller (a Feather RP2040 in the drive base, JSON lines over USB serial):
    // the wheels, the odometry, the bumpers, the cliff sensors, docked, and the battery. Stated in docs/devices.md
    // (§ CommandAGI-Assistant-001-Home's drive); the firmware and this driver are not written.
    { id: 'assistant-drive-serial', arming: true, label: 'CommandAGI-Assistant-001-Home drive controller (JSON lines over USB serial)', format: 'json-records', dialect: 'assistant-drive', transport: 'serial', runs: 'page', status: 'planned', verified: 'none', config: SERIAL_PORT_CONFIG },
    { id: 'deskassistant-body-sealed-serial', label: 'CommandAGI DeskAssistant-002 sealed body state (USB serial)', format: 'state', dialect: 'deskassistant-body', transport: 'serial', runs: 'page', status: 'planned', verified: 'none' },
    { id: 'labrat-servo-hub-serial', arming: true, label: 'LabRat servo hub (JSON lines over USB serial)', format: 'json-records', dialect: 'labrat-servo-hub', transport: 'serial', runs: 'page', status: 'planned', verified: 'none' },
    { id: 'labrat-servo-hub-ble', arming: true, label: 'LabRat servo hub (JSON lines over Bluetooth)', format: 'json-records', dialect: 'labrat-servo-hub', transport: 'bluetooth', runs: 'page', status: 'planned', verified: 'none' },
    // Lab instruments on their makers' protocols (docs/devices.md § lab instruments). Each is verified against a software
    // fake of its documented protocol only: no shaker, reader or robot has been reached.
    // A QInstruments BioShake (3000-T, Q1 …) on its RS-232 command set (Integration Manual 010.8), through a USB-serial
    // adapter the host holds: shaking, temperature and the plate lock, armed; shakeOff and shakeEmergencyOff always go.
    { id: 'bioshake-serial', arming: true, label: 'QInstruments BioShake shaker (RS-232 command set, USB-serial adapter on this host)', format: 'bioshake', transport: 'serial', runs: 'host', status: 'implemented', verified: 'loopback', config: [{ key: 'path', label: 'serial port of the adapter (e.g. /dev/ttyUSB0)' }] },
    // A Byonoy Absorbance 96 (Automate) on USB HID, through Linux's hidraw node, as PyLabRobot's driver speaks it. A reading
    // moves nothing: a grant to send is enough, and stop aborts the reading in flight.
    { id: 'byonoy-hid', grant: 'send', label: 'Byonoy Absorbance 96 plate reader (USB HID through Linux hidraw, PyLabRobot\'s reports)', format: 'byonoy-absorbance', transport: 'hid', runs: 'host', status: 'implemented', verified: 'loopback', config: [{ key: 'path', label: 'HID node of the reader (/dev/hidrawN)' }] },
    // An Opentrons Flex through its robot-server HTTP API (port 31950): a Python protocol uploaded, run and played; pause
    // and stop always go to the robot's current run.
    { id: 'opentrons-http', arming: true, label: 'Opentrons Flex (robot-server HTTP API, port 31950)', format: 'opentrons-run', transport: 'http', runs: 'host', status: 'implemented', verified: 'loopback', config: [{ key: 'host', label: 'robot address (host name, IP or http:// URL)', placeholder: 'flex.local' }, { key: 'port', label: 'port', type: 'number', placeholder: '31950' }] },
    // An ArduPilot autopilot over MAVLink 2 on UDP (local-host/drivers/mavlink-link.mjs): the channels of one vehicle
    // share one link when they are opened with the same settings. Verified against ArduPlane SITL, not an aircraft.
    { id: 'mavlink-udp', label: 'MAVLink 2 telemetry (ArduPilot, UDP)', format: 'mavlink', transport: 'udp', runs: 'host', status: 'implemented', verified: 'loopback', config: [...MAVLINK_CONFIG, { key: 'attitudeHz', label: 'ATTITUDE_QUATERNION rate (Hz)', type: 'number', default: 10 }] },
    { id: 'mavlink-command-udp', arming: true, label: 'MAVLink 2 commands: modes, arm, missions (ArduPlane, ArduCopter, UDP)', format: 'mavlink-command', transport: 'udp', runs: 'host', status: 'implemented', verified: 'loopback', config: MAVLINK_CONFIG },
    { id: 'mavlink-param-udp', arming: true, label: 'MAVLink 2 parameters (ArduPilot, UDP)', format: 'mavlink-param', transport: 'udp', runs: 'host', status: 'implemented', verified: 'loopback', config: MAVLINK_CONFIG },
    { id: 'ardupilot-log-udp', label: 'ArduPilot dataflash logs over MAVLink (UDP)', format: 'ardupilot-bin', transport: 'udp', runs: 'host', status: 'implemented', verified: 'loopback', config: MAVLINK_CONFIG }
]);
/**
 * Channel formats that, by design, only a simulator takes: an airframe's inputs and its truth (flight-sim), and a
 * scene's own commands (`sim-command`, sim.js SIM_INPUT: a simulated person's joints and goal, the human avatar's). No
 * physical driver will take them, so a physical run of such a channel finds none.
 */
export const SIMULATION_FORMATS = Object.freeze(['flight-input', 'flight-state', 'sim-command']);
/** Simulators: what a simulated run may bind, by channel format. */
export const SIMULATORS = Object.freeze([
    { id: 'gcode-sim', label: 'G-code simulator', format: 'gcode-chat', status: 'implemented' },
    { id: 'servo-sim', label: 'servo bus simulator', format: 'servo-bus', status: 'implemented' },
    // An arm controller's joints channel (adapters/drivers/simulate.js openArm): the unit is a robot of the run's scene
    // (a design's tracked <unit>, or a robot the scene declares with the unit's id). Its state's track and its joint
    // moves step it there; its states are the engine's joint angles. A run whose scene holds no such robot refuses it.
    { id: 'arm-sim', label: 'arm simulator (the unit as a robot of the run\'s scene: its track and joint moves step it, its states are where its joints are)', formats: ['ur-rtde', 'franka-fci'], status: 'implemented' },
    { id: 'state-sim', label: 'state simulator (reports the values the channel declares in simulated)', format: 'state', status: 'implemented' },
    { id: 'camera-sim', label: 'camera simulator (the world\'s scene as the camera unit sees it, rendered here)', format: 'video', status: 'implemented' },
    // A simulated person's goal (the human avatar's `goal` channel): the goal command of the run's simulation session,
    // given as the page gives it (adapters/sim-session.js), recorded with its principal before the engine has it. Only a
    // run whose scene has people steps in a session (local-host/control.mjs); its people are units of the run (designs.js runUnits).
    { id: 'scene-sim', label: 'a simulated person\'s goal (the run\'s simulation session\'s goal command, as the page gives it)', format: 'sim-command', status: 'implemented' },
    { id: 'firmware-sim', label: 'firmware simulator (two slots; boots a simulated image)', format: 'firmware', status: 'implemented' },
    // The LabRat servo hub's firmware (protocols/labrat-servo-hub.js): its channels' pulses and the syringe plunger its
    // channel declares (`syringe`), as adapters/sim-servo-hub.js models them. Before verb-sim, which takes json-records too.
    { id: 'hub-sim', label: 'servo hub simulator (LabRat: each channel\'s pulse and the syringe plunger)', format: 'json-records', dialect: 'labrat-servo-hub', status: 'implemented' },
    // A computer's screen, keyboard and pointer in a simulation: its own host driver, a computaco simulated computer.
    { id: 'computer-sim', label: 'computer simulator (a ComputerWorld desktop on computaco)', format: 'computer-use', status: 'implemented', driver: 'computaco' },
    // A scene's aircraft (its airframe's channels), and a MAVLink channel that names the simulated autopilot that flies
    // it (`simulated: { autopilot }`). Before verb-sim, which takes any other mavlink-command channel.
    { id: 'flight-sim', label: 'flight simulator (the scene\'s 6-DOF airframe; MAVLink through its simulated autopilot)', formats: ['flight-input', 'flight-state', 'mavlink', 'mavlink-command'], autopilot: ['mavlink', 'mavlink-command'], status: 'implemented', driver: 'flight-sim' },
    // A declared value is the same in a simulation (adapters/drivers/declared.js): a principal says it. Before verb-sim.
    { id: 'declared-sim', label: 'a declared value (the same in a simulation: what a principal says, recorded as the state)', format: 'json-records', dialect: 'declared', status: 'implemented' },
    // A channel whose driver declares verbs (channelVerbs) and that no machine model simulates: each verb's parameters
    // are checked as the controls check them, and the command is recorded; nothing is assumed about what it did.
    { id: 'verb-sim', label: 'verb simulator (checks and records each verb the channel declares; keeps no model of the machine)', formats: ['mavlink-command', 'centaur-link', 'json-records'], verbs: true, status: 'implemented' }
]);
/**
 * The simulator a simulation run records in run.json (`simulator: { driver, settings }`, docs/worlds-and-runs.md):
 * the `simulate` adapter and its step times, so that a later run can simulate it again. The simulators are
 * deterministic, so there is no seed to record.
 */
export const SIMULATION = Object.freeze({ driver: 'simulate', settings: Object.freeze({ stepMs: 80, servoStepMs: 20 }) });
const matches = (d, c) => d.format === c.format && d.transport === c.transport && (d.dialect === undefined || d.dialect === c.dialect);
/** The drivers that fit a channel, implemented or not. */
export const driversFor = channel => DRIVERS.filter(d => !d.simulation && matches(d, channel));
/**
 * Whether a driver takes a program (`session.run`): false only for a driver whose channel starts work already on the
 * machine (a resin printer starts a sliced file it holds, which no upload can carry). A driver id with no row, and a
 * simulator, take one.
 */
export const takesProgram = driverId => DRIVERS.find(d => d.id === driverId)?.programs !== false;
/** Whether driver `id` is a simulator: the page's `simulate`, or a host driver whose row says `simulation: true` (computaco). */
export const simulates = id => id === 'simulate' || DRIVERS.find(d => d.id === id)?.simulation === true;
/**
 * Which driver may bind a channel in a run of this `reality`, and why not when none may. A physical run (only ever of
 * a physical world: streams.js validateRunOf) gets a real driver only for an exact, implemented protocol; a simulated
 * run gets only simulators. Binding still takes an explicit user action.
 * -> { adapter: driver/simulator id | null, driver?, reason }
 */
export function bindingFor(channel, reality, unit = {}) {
    const none = reason => ({ adapter: null, reason });
    if (reality !== 'physical') {
        const sim = SIMULATORS.find(s => (s.formats ?? [s.format]).includes(channel.format) && (s.dialect === undefined || s.dialect === channel.dialect) && s.status === 'implemented' && (!s.verbs || channelVerbs(channel).length > 0) && (!s.autopilot?.includes(channel.format) || !!channel.simulated?.autopilot));
        // A simulator run by a driver of its own (computer-sim: computaco) is that driver: its connection fields are its.
        if (sim)
            return { adapter: sim.driver ?? 'simulate', driver: (sim.driver && DRIVERS.find(d => d.id === sim.driver)) || sim, reason: `${sim.label}: nothing reaches hardware` };
        return none(`no simulator for ${channel.format === channel.medium ? channel.medium : channel.format} yet; a simulation never opens real hardware`);
    }
    if (unit.support === 'manual')
        return none('inventory only: use the manufacturer application; no hardware adapter is advertised');
    const fits = driversFor(channel);
    if (!fits.length)
        return none(`no driver for ${channel.format}${channel.dialect ? ' · ' + channel.dialect : ''} over ${channel.transport ?? 'an unnamed transport'}`);
    const ready = fits.find(d => d.status === 'implemented');
    if (!ready)
        return none(`${fits[0].label}: not implemented yet`);
    return { adapter: ready.id, driver: ready, reason: `${ready.label} · ${ready.verified === 'none' ? 'not exercised on hardware' : `verified: ${ready.verified}`}` };
}
/**
 * The verbs a line-oriented controller's session takes through `send({ verb, … })` (docs/devices.md § drivers), per
 * dialect, as the devices view's controls: `safing` ones (hold, E-stop) are always allowed; the rest take a `send`
 * grant. A `value` verb carries a number (`unit`); `targets` names what it sets. The driver still refuses what the
 * machine cannot do (laser power on a spindle machine, homing while a program runs); this table says what exists.
 */
const HOLD = { verb: 'hold', label: 'hold', icon: 'pause', safing: true, title: 'pause: feed hold where the controller has one, else no further lines' };
// Marlin has no feed hold and its hold is a pause of our streaming, so a unit stop needs this one: safing takes the first.
const STOP_PRINT = { verb: 'stop', words: 'stop-print', label: 'stop', icon: 'stop-square', safing: true, title: 'stop: no further lines, heaters off, steppers off; M112 during homing or a heat wait' };
// Smoothieware has no feed hold outside grbl_mode, so a unit stop needs its halt (0x18), which stops motion, flushes the
// receive buffer and switches off the heaters, the spindle and the laser. M999 clears it. Safing takes the first verb.
const HALT = { verb: 'stop', label: 'halt', icon: 'stop-square', safing: true, title: 'halt (0x18): stops motion, flushes the buffer, heaters, spindle and laser off; clear it with M999' };
const RESUME = { verb: 'resume', label: 'resume', icon: 'play', title: 'continue after a hold' };
const HOME = { verb: 'home', label: 'home', icon: 'home', title: 'run the homing cycle (idle only)' };
// A machine with no homing switches: a principal states the head is where GRBL reports it, and jogs are then held to the travel from there.
const DECLARE_POSITION = { verb: 'declare-position', label: 'position is known here', icon: 'pin', title: 'no homing switches: say the head is where the controller reports it (its MPos); jogs are then held to the travel from here; a reset, an alarm or a lost link makes it unknown again' };
const FEED = { verb: 'feedOverride', label: 'feed', icon: 'fast-forward', value: true, unit: '%', min: 10, max: 200, placeholder: '100' };
const TEMP = { verb: 'temp', label: 'temperature', icon: 'zap', value: true, unit: '°C', min: 0, targets: ['nozzle', 'bed'], placeholder: '0 = off' };
const SPINDLE = { verb: 'spindle', label: 'spindle', icon: 'refresh', value: true, unit: 'rpm', min: 0, placeholder: '0 = stop' };
export const LINE_VERBS = Object.freeze({
    grbl: [HOLD, RESUME, { verb: 'unlock', words: 'unlock-grbl', label: 'unlock $X', icon: 'key', title: 'clear an alarm lock without homing: only once the machine is known safe' }, HOME, DECLARE_POSITION, { verb: 'reset', label: 'soft reset', icon: 'undo', rare: true, title: 'flush the planner; position may be lost (state unknown until reconnected)' }, FEED, SPINDLE, { verb: 'laser', label: 'laser', icon: 'crosshair', value: true, unit: '%', min: 0, max: 100, placeholder: '0 = off' }],
    marlin: [STOP_PRINT, HOLD, RESUME, HOME, { ...FEED, max: 999 }, TEMP],
    smoothie: [HALT, HOLD, RESUME, { verb: 'unlock', words: 'unlock-smoothie', label: 'clear halt M999', icon: 'key', title: 'clear a halt: only once the machine is known safe' }, HOME, { ...FEED, max: 1000 }, SPINDLE, { verb: 'laser', words: 'laser-scale', label: 'laser scale', icon: 'crosshair', value: true, unit: '%', min: 0, max: 100, placeholder: '100' }, TEMP],
    'linuxcnc-rsh': [HOLD, RESUME, { verb: 'estop', label: 'E-stop', icon: 'stop-square', safing: true, title: 'set estop on' }, HOME, { ...FEED, min: 0 }]
});
/** The line-link verbs for a channel (a gcode-chat dialect, or the linuxcnc-rsh format); [] for anything else. */
export const lineVerbs = channel => LINE_VERBS[channel?.format === 'gcode-chat' ? channel.dialect : channel?.format] ?? [];
/**
 * The verbs of a driver whose session takes `send({ verb, … })` records, by driver id: what the devices view's one
 * control row offers and what the verb simulator checks. Each is { verb, label, icon, title, rare?, params? }; a param is
 * { key, label, type: 'number' | 'choice' | 'text' | 'json' | 'clip', unit?, min?, max?, choices?, placeholder? }, and
 * `from` / `maxFrom` name a field of the channel that narrows it (its declared modes, its altitude limit). Arming is the
 * session's own act (`arming: true`), not a verb here. Whether a verb is safing is safing.js's one rule.
 */
// The robot drivers' safing verbs: each driver sends its protocol's own act for each, or says that its protocol has none.
const ROBOT_STOP = { verb: 'stop', words: 'stop-robot', label: 'stop', icon: 'stop-square', title: 'stop: the controller stops the motion it runs and drops what is queued' };
const ROBOT_PROTECTIVE_STOP = { verb: 'protective-stop', label: 'protective stop', icon: 'pause', title: 'a protective stop: the controller stops and holds until it is cleared there' };
const TORQUE_OFF = { verb: 'torque', fixed: { on: false }, words: 'torque-off', label: 'torque off', icon: 'zap', title: 'torque off: the motors are no longer driven (a robot that stands may fall: support it)' };
const ROBOT_JOINTS = { verb: 'joints', label: 'joint move', icon: 'sliders', title: 'one joint move: every joint named, inside its declared range, at most limits.speed and limits.acceleration', params: [{ key: 'joints', label: 'joint positions in rad (JSON)', type: 'json', placeholder: '{"shoulder_pan_joint":0, …}' }, { key: 'speed', label: 'speed', type: 'number', unit: 'rad/s', min: 0, maxFrom: 'limits.speed' }] };
const DRIVER_VERBS = Object.freeze({
    'mavlink-command-udp': [
        { verb: 'rtl', label: 'return to launch', icon: 'home', title: 'mode RTL: the autopilot flies home' },
        { verb: 'qland', label: 'land (QLAND)', icon: 'download', title: 'mode QLAND: a VTOL landing where it is' },
        { verb: 'disarm', label: 'disarm motors', icon: 'shield', title: 'disarm, not forced: ArduPlane refuses it in flight, so end a flight with return to launch or land' },
        { verb: 'mode', label: 'mode', icon: 'gear', title: 'set a flight mode the channel declares', params: [{ key: 'mode', label: 'mode', type: 'choice', choices: [...new Set([...Object.keys(PLANE_MODES), ...Object.keys(COPTER_MODES)])].filter(m => m !== 'INITIALISING'), from: 'limits.modes' }] },
        { verb: 'arm-motors', label: 'arm motors', icon: 'zap', title: 'arm the motors: the autopilot runs its own arming checks' },
        { verb: 'takeoff', label: 'take off', icon: 'arrow-up', title: 'take off to an altitude above here (a QuadPlane, armed, in GUIDED)', params: [{ key: 'alt', label: 'altitude', type: 'number', unit: 'm', min: 1, maxFrom: 'limits.altitude_m' }] },
        { verb: 'mission', label: 'upload mission', icon: 'upload', title: 'upload a mission: the autopilot asks for each item; it flies them only after start mission or AUTO', params: [{ key: 'items', label: 'mission items (JSON)', type: 'json', placeholder: '[{"command":"WAYPOINT","lat":0,"lon":0,"alt":50}]' }] },
        { verb: 'mission-start', label: 'start mission', icon: 'flag', title: 'fly the uploaded mission from its first item (AUTO)' },
        { verb: 'mission-clear', label: 'clear mission', icon: 'x', rare: true, title: 'clear the mission the autopilot holds' },
        { verb: 'signing-setup', label: 'give the signing key', icon: 'key', rare: true, title: 'a person only, on the ground: send SETUP_SIGNING with a key of this host\'s secret store; then the link refuses every frame not signed with it', params: [{ key: 'key', label: 'key name in the secret store', type: 'text', placeholder: 'MAVLINK_VTOL_1' }] }
    ],
    'centaur-link-serial': [
        { verb: 'stop', words: 'stop-legs', label: 'stop', icon: 'stop-square', title: 'STOP: the bridge latches until a person resets the safety relay' },
        { verb: 'targets', label: 'joint targets', icon: 'sliders', title: 'one TARGETS frame: every joint of the link with q, dq, kp, kd and tau, inside the declared bounds', params: [{ key: 'joints', label: 'joint targets (JSON)', type: 'json', placeholder: '{"FL_hip_abad":{"q":0,"dq":0,"kp":20,"kd":1,"tau":0}, …}' }] },
        { verb: 'zero', label: 'zero a joint', icon: 'crosshair', title: 'set a joint\'s zero where it is now (only while the bridge is disarmed)', params: [{ key: 'joint', label: 'joint', type: 'choice', choices: [...CENTAUR_JOINTS] }] }
    ],
    'declared-value': [
        { verb: 'set', label: 'declare', icon: 'pencil', title: 'declare the values: a principal\'s word, recorded as the channel\'s state; nothing measures it', params: [{ key: 'values', label: 'values (JSON)', type: 'json', placeholder: '{"left_kg":0,"right_kg":0}' }] }
    ],
    'ros2-rosbridge': [
        ROBOT_STOP, ROBOT_PROTECTIVE_STOP,
        { verb: 'drive', label: 'drive', icon: 'move', title: 'one Twist on cmd_vel, repeated at the channel\'s rate for its duration, then a zero Twist: inside limits.linear, limits.angular and limits.durationMs', params: [{ key: 'linear', label: 'forward speed (negative: back)', type: 'number', unit: 'm/s', maxFrom: 'limits.linear' }, { key: 'angular', label: 'turn rate (negative: right)', type: 'number', unit: 'rad/s', maxFrom: 'limits.angular' }, { key: 'durationMs', label: 'for', type: 'number', unit: 'ms', min: 1, maxFrom: 'limits.durationMs' }] }
    ],
    'unitree-sdk2-rosbridge': [
        ROBOT_STOP, ROBOT_PROTECTIVE_STOP, TORQUE_OFF,
        { verb: 'targets', label: 'joint targets', icon: 'sliders', title: 'one LowCmd: every joint with q, dq, kp, kd and tau, inside its declared range and limits.kp, limits.kd, limits.tau', params: [{ key: 'targets', label: 'joint targets (JSON)', type: 'json', placeholder: '{"FL_hip_joint":{"q":0,"dq":0,"kp":20,"kd":0.5,"tau":0}, …}' }] }
    ],
    'ur-rtde': [
        ROBOT_STOP, ROBOT_PROTECTIVE_STOP, TORQUE_OFF, ROBOT_JOINTS
    ],
    'franka-fci': [
        ROBOT_STOP, ROBOT_PROTECTIVE_STOP, TORQUE_OFF, ROBOT_JOINTS,
        { verb: 'recover', label: 'error recovery', icon: 'refresh', rare: true, title: 'AutomaticErrorRecovery: clears a reflex once the cause is gone (armed only)' }
    ],
    'bioshake-serial': [
        { verb: 'stop', words: 'stop-shaker', label: 'stop', icon: 'stop-square', title: 'shakeOff: decelerate, go home and lock there; then tempOff' },
        { verb: 'emergency', label: 'emergency off', icon: 'zap', title: 'shakeEmergencyOff: stop at once at an undefined position, ignoring the deceleration time; then tempOff' },
        { verb: 'shake', label: 'shake', icon: 'refresh', title: 'shake at a speed inside the device\'s range and limits.rpm, until stopped', params: [{ key: 'rpm', label: 'speed', type: 'number', unit: 'rpm', min: 0, maxFrom: 'limits.rpm.1' }] },
        { verb: 'shake-for', label: 'shake for', icon: 'refresh', title: 'shake at a speed for a time (shakeOnWithRuntime), then stop', params: [{ key: 'rpm', label: 'speed', type: 'number', unit: 'rpm', min: 0, maxFrom: 'limits.rpm.1' }, { key: 'seconds', label: 'time', type: 'number', unit: 's', min: 1, max: 999999 }] },
        { verb: 'temp', label: 'temperature', icon: 'sliders', title: 'set the plate temperature and switch control on (tenths of a degree, inside getTempMin..getTempMax and limits.celsius)', params: [{ key: 'celsius', label: 'temperature', type: 'number', unit: '°C', maxFrom: 'limits.celsius.1' }] },
        { verb: 'temp-off', label: 'temperature off', icon: 'x', title: 'tempOff: heating and cooling off' },
        { verb: 'lock', label: 'lock plate', icon: 'shield', title: 'setElmLockPos: close the plate lock (under 3 s)' },
        { verb: 'unlock', label: 'unlock plate', icon: 'key', title: 'setElmUnlockPos: open the plate lock, only with the shaker stopped at home' },
        { verb: 'home', label: 'home', icon: 'home', rare: true, title: 'shakeGoHome: move to the home position and lock there' },
        { verb: 'read', label: 'read', icon: 'eye', title: 'read the shake state, speed, temperature and plate lock' }
    ],
    'byonoy-hid': [
        { verb: 'stop', words: 'stop-reading', label: 'stop', icon: 'stop-square', title: 'abort the reading in flight; the reader sends no answer to it' },
        { verb: 'reference', label: 'reference', icon: 'crosshair', title: 'the reference reading (660 nm, plate slot empty), as PyLabRobot\'s setup takes it: read-plate needs it once per session' },
        { verb: 'read-plate', label: 'read plate', icon: 'grid', title: 'read all 96 wells at one wavelength the reader offers', params: [{ key: 'wavelength', label: 'wavelength', type: 'number', unit: 'nm', min: 200, max: 1000 }] },
        { verb: 'status', label: 'status', icon: 'eye', title: 'read the reader\'s status and environment (slot, error code, temperature, humidity)' }
    ],
    'opentrons-http': [
        { verb: 'stop', words: 'stop-run', label: 'stop', icon: 'stop-square', title: 'stop (cancel) the robot\'s current run' },
        { verb: 'pause', label: 'pause', icon: 'pause', title: 'pause the robot\'s current run' },
        { verb: 'resume', label: 'resume', icon: 'play', title: 'play a paused run again' },
        { verb: 'status', label: 'status', icon: 'eye', title: 'read the current run\'s status' }
    ],
    'host-wire-speaker': [
        { verb: 'stop', words: 'stop-speaker', label: 'stop', icon: 'stop-square', title: 'present_stop: silence; the device does not say whether the sound stopped' },
        { verb: 'play', label: 'play a clip', icon: 'music', title: 'play a WAV, OGG, WebM or MP4 clip on the device: recorded with its digest before it is sent', params: [{ key: 'url', label: 'clip', type: 'clip' }] }
    ]
});
const fieldOf = (channel, path) => path.split('.').reduce((x, k) => x?.[k], channel);
/** A verb's parameters: its own, or a line verb's number (`value`) and what it sets (`target`). */
export function verbParams(spec) {
    if (spec.params)
        return spec.params;
    if (!spec.value)
        return [];
    return [...(spec.targets ? [{ key: 'target', label: 'target', type: 'choice', choices: spec.targets }] : []), { key: 'value', label: spec.label, type: 'number', unit: spec.unit, min: spec.min, max: spec.max, placeholder: spec.placeholder }];
}
/**
 * The verbs a channel takes, as its controls and the verb simulator read them: a line controller's (LINE_VERBS), else
 * those of the implemented driver that fits the channel (DRIVER_VERBS), kept to the channel's own `verbs` when it
 * declares them (a safing verb is always kept). Each says whether it is `safing` (safing.js), and its parameters are
 * narrowed by the channel (its declared modes, its altitude limit).
 */
export function channelVerbs(channel) {
    const line = lineVerbs(channel);
    const driver = line.length ? null : driversFor(channel ?? {}).find(d => d.status === 'implemented' && DRIVER_VERBS[d.id]);
    const allowed = Array.isArray(channel?.verbs) ? channel.verbs : null;
    return (line.length ? line : DRIVER_VERBS[driver?.id] ?? [])
        .map(spec => ({ ...spec, safing: isSafingCommand({ verb: spec.verb, ...spec.fixed }) }))
        .filter(spec => !allowed || spec.safing || allowed.includes(spec.verb))
        .map(spec => !spec.params ? spec : {
        ...spec, params: spec.params.map(p => {
            const from = p.from ? fieldOf(channel, p.from) : undefined, most = p.maxFrom ? fieldOf(channel, p.maxFrom) : undefined;
            return { ...p, ...(Array.isArray(from) && from.length ? { choices: from.map(String) } : {}), ...(Number.isFinite(most) ? { max: Math.min(p.max ?? Infinity, most) } : {}) };
        })
    });
}
/** A verb's command record from what was typed: numbers checked against the verb's range, never guessed. */
export function verbRecord(spec, typed = {}) {
    const record = { verb: spec.verb, ...spec.fixed };
    for (const p of verbParams(spec)) {
        const raw = typed[p.key];
        if (p.type === 'number') {
            const v = Number(raw);
            if (raw === '' || raw === undefined || raw === null || !Number.isFinite(v))
                throw Error(`${spec.label}: type a number${p.unit ? ` in ${p.unit}` : ''}`);
            if (v < (p.min ?? -Infinity) || v > (p.max ?? Infinity))
                throw Error(`${spec.label}: ${p.min ?? '…'}..${p.max ?? '…'}${p.unit ? ` ${p.unit}` : ''}`);
            record[p.key] = v;
        }
        else if (p.type === 'choice') {
            if (!p.choices.includes(raw))
                throw Error(`${spec.label}: ${p.key} is ${p.choices.length > 2 ? `one of ${p.choices.join(', ')}` : p.choices.join(' or ')}`);
            record[p.key] = raw;
        }
        else if (p.type === 'json') {
            let v = raw;
            if (typeof raw === 'string') {
                try {
                    v = JSON.parse(raw);
                }
                catch {
                    throw Error(`${spec.label}: ${p.label} is not JSON`);
                }
            }
            if (v === undefined || v === null || typeof v !== 'object')
                throw Error(`${spec.label}: ${p.label} is not a JSON object or list`);
            record[p.key] = v;
        }
        else {
            if (typeof raw !== 'string' || !raw.trim())
                throw Error(`${spec.label}: ${p.label} is empty`);
            record[p.key] = raw;
        }
    }
    return record;
}
