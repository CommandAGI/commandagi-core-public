import ExpoModulesCore

/**
 * iOS CANNOT BE A HID RELAY, and this stub exists to say so in the one place a caller would look.
 *
 * CoreBluetooth will happily publish a custom GATT service, so it is tempting to assume HID is just
 * another one. It is not: HID-over-GATT (service 0x1812) is on the system's reserved list, and
 * `CBPeripheralManager` refuses to advertise it from a third-party app. There is no entitlement to
 * request. The same is true of the classic Bluetooth HID profile, which iOS does not expose at all.
 *
 * So the asymmetry is permanent, and it is worth stating precisely because it is easy to get backwards:
 *
 *   - an iPhone can be the TARGET of a relay — it accepts a paired pointer system-wide through
 *     AssistiveTouch, which is exactly what makes the whole relay approach work for iOS;
 *   - an iPhone cannot BE the relay for anything else.
 *
 * The TS layer reads `isSupported()` and routes around it, and `HID_RELAY_PROVIDERS` in
 * `@commandagi/core` records the same fact as `{ status: "blocked", reason: "ios-reserves-hogp" }` so
 * a UI can explain rather than silently omit the option. Keeping this file as an honest no-op — rather
 * than deleting it — is what keeps the JS contract identical on both platforms, so no caller needs a
 * `Platform.OS` branch.
 */
public class CommandagiHidModule: Module {
  public func definition() -> ModuleDefinition {
    Name("CommandagiHid")

    Function("isSupported") { () -> Bool in
      false
    }

    Function("isConnected") { () -> Bool in
      false
    }

    Function("connectedHostName") { () -> String? in
      nil
    }

    // Every mutating verb rejects rather than resolving quietly. A relay that accepted intents and
    // dropped them would let an agent believe it had tapped — and the next action would be computed
    // from a screen state that never happened, which is a far worse failure than a refusal.
    AsyncFunction("register") { (promise: Promise) in
      promise.reject("hid_unsupported_platform", "iOS does not allow an app to act as a Bluetooth HID device.", nil)
    }

    AsyncFunction("unregister") { () -> Bool in true }

    AsyncFunction("moveTo") { (_: Double, _: Double, _: Bool) -> Bool in
      throw Exception(name: "hid_unsupported_platform", description: "iOS cannot act as a HID relay.")
    }
    AsyncFunction("move") { (_: Int, _: Int) -> Bool in
      throw Exception(name: "hid_unsupported_platform", description: "iOS cannot act as a HID relay.")
    }
    AsyncFunction("buttonDown") { (_: Int) -> Bool in
      throw Exception(name: "hid_unsupported_platform", description: "iOS cannot act as a HID relay.")
    }
    AsyncFunction("buttonUp") { (_: Int) -> Bool in
      throw Exception(name: "hid_unsupported_platform", description: "iOS cannot act as a HID relay.")
    }
    AsyncFunction("scroll") { (_: Int) -> Bool in
      throw Exception(name: "hid_unsupported_platform", description: "iOS cannot act as a HID relay.")
    }
    AsyncFunction("key") { (_: Int, _: [Int]) -> Bool in
      throw Exception(name: "hid_unsupported_platform", description: "iOS cannot act as a HID relay.")
    }
  }
}
