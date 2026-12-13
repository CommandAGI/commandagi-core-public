import ExpoModulesCore

/**
 * CommandagiRobotModule (iOS): no USB serial ports.
 *
 * iOS does not let an app open an arbitrary USB serial device (MFi), so the phone cannot hold a wired servo bus as
 * Android does over USB-OTG. The same byte-port contract answers "no port": `listPorts` is empty, `openPort` is false,
 * and `writePort` throws, so the JavaScript driver reports no robot and the phone stays a camera and worker.
 */
public final class CommandagiRobotModule: Module {
  public func definition() -> ModuleDefinition {
    Name("CommandagiRobot")

    Events("onSerialData", "onSerialClose")

    AsyncFunction("isSerialPresent") { () -> Bool in false }
    AsyncFunction("isSerialAttached") { () -> Bool in false }
    AsyncFunction("listPorts") { () -> [[String: Any]] in [] }
    AsyncFunction("requestSerialPermission") { (_ port: String?) -> Bool in false }
    AsyncFunction("openPort") { (_ port: String, _ baud: Int) -> Bool in false }
    AsyncFunction("writePort") { (_ port: String, _ data: String) throws -> Void in
      throw Exception(name: "NoSerialPort", description: "iOS has no USB serial port")
    }
    AsyncFunction("closePort") { (_ port: String) -> Void in }
  }
}
