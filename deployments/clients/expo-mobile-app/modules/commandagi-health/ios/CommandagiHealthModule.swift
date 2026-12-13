import ExpoModulesCore
import HealthKit

public final class CommandagiHealthModule: Module {
  private let store = HKHealthStore()
  private let enabledKey = "commandagi.edge.apple-health.enabled"

  public func definition() -> ModuleDefinition {
    Name("CommandagiHealth")

    AsyncFunction("providerId") { () -> String? in "apple-health" }

    AsyncFunction("isAvailable") { (integration: String) -> Bool in
      integration == "apple-health" && HKHealthStore.isHealthDataAvailable()
    }

    AsyncFunction("status") { (integration: String) -> [String: Any] in
      self.statusBody(integration)
    }

    AsyncFunction("authorize") {
      (integration: String, requested: [String], promise: Promise) in
      guard integration == "apple-health", HKHealthStore.isHealthDataAvailable() else {
        promise.resolve(self.statusBody(integration))
        return
      }
      let types = self.readTypes(requested)
      self.store.requestAuthorization(toShare: [], read: types) { success, error in
        if success {
          UserDefaults.standard.set(true, forKey: self.enabledKey)
          promise.resolve(self.statusBody(integration))
        } else {
          promise.reject(
            "ERR_HEALTH_AUTHORIZATION",
            error?.localizedDescription ?? "Apple Health authorization was not granted"
          )
        }
      }
    }

    AsyncFunction("disconnect") { (integration: String) -> [String: Any] in
      if integration == "apple-health" {
        UserDefaults.standard.set(false, forKey: self.enabledKey)
      }
      return self.statusBody(integration)
    }

    AsyncFunction("summary") {
      (integration: String, fromMs: Double, toMs: Double, promise: Promise) in
      guard integration == "apple-health", HKHealthStore.isHealthDataAvailable() else {
        promise.reject("ERR_HEALTH_UNAVAILABLE", "Apple Health is unavailable on this device")
        return
      }
      guard UserDefaults.standard.bool(forKey: self.enabledKey) else {
        promise.reject("ERR_HEALTH_NOT_CONNECTED", "Apple Health sharing is disabled in CommandAGI")
        return
      }
      let from = Date(timeIntervalSince1970: fromMs / 1000)
      let to = Date(timeIntervalSince1970: toMs / 1000)
      guard from < to else {
        promise.reject("ERR_HEALTH_RANGE", "The health summary time range is invalid")
        return
      }
      self.querySummary(from: from, to: to) { body in
        promise.resolve(body)
      }
    }
  }

  private func statusBody(_ integration: String) -> [String: Any] {
    [
      "provider": "apple-health",
      "available": integration == "apple-health" && HKHealthStore.isHealthDataAvailable(),
      "sharingEnabled": UserDefaults.standard.bool(forKey: enabledKey),
      // Apple intentionally does not reveal whether read access to a particular type was denied.
      "granted": [],
      "note": "Apple keeps per-type read authorization private; empty results can mean no samples or denied access."
    ]
  }

  private func readTypes(_ requested: [String]) -> Set<HKObjectType> {
    var out = Set<HKObjectType>()
    for key in requested {
      switch key {
      case "steps":
        if let type = HKQuantityType.quantityType(forIdentifier: .stepCount) { out.insert(type) }
      case "activeEnergy":
        if let type = HKQuantityType.quantityType(forIdentifier: .activeEnergyBurned) { out.insert(type) }
      case "heartRate":
        if let type = HKQuantityType.quantityType(forIdentifier: .heartRate) { out.insert(type) }
      case "sleep":
        if let type = HKCategoryType.categoryType(forIdentifier: .sleepAnalysis) { out.insert(type) }
      case "workouts":
        out.insert(HKObjectType.workoutType())
      default:
        break
      }
    }
    return out
  }

  private func querySummary(from: Date, to: Date, completion: @escaping ([String: Any]) -> Void) {
    let predicate = HKQuery.predicateForSamples(withStart: from, end: to, options: .strictStartDate)
    let group = DispatchGroup()
    let lock = NSLock()
    var body: [String: Any] = [
      "from": from.timeIntervalSince1970 * 1000,
      "to": to.timeIntervalSince1970 * 1000
    ]

    func set(_ key: String, _ value: Any) {
      lock.lock()
      body[key] = value
      lock.unlock()
    }

    if let steps = HKQuantityType.quantityType(forIdentifier: .stepCount) {
      group.enter()
      store.execute(HKStatisticsQuery(
        quantityType: steps,
        quantitySamplePredicate: predicate,
        options: .cumulativeSum
      ) { _, result, _ in
        set("steps", Int((result?.sumQuantity()?.doubleValue(for: .count()) ?? 0).rounded()))
        group.leave()
      })
    }

    if let energy = HKQuantityType.quantityType(forIdentifier: .activeEnergyBurned) {
      group.enter()
      store.execute(HKStatisticsQuery(
        quantityType: energy,
        quantitySamplePredicate: predicate,
        options: .cumulativeSum
      ) { _, result, _ in
        set("activeEnergyKcal", result?.sumQuantity()?.doubleValue(for: .kilocalorie()) ?? 0)
        group.leave()
      })
    }

    if let heart = HKQuantityType.quantityType(forIdentifier: .heartRate) {
      group.enter()
      store.execute(HKStatisticsQuery(
        quantityType: heart,
        quantitySamplePredicate: predicate,
        options: [.discreteAverage]
      ) { _, result, _ in
        let unit = HKUnit.count().unitDivided(by: .minute())
        let average = result?.averageQuantity()?.doubleValue(for: unit) ?? 0
        set("heartRate", ["averageBpm": average])
        group.leave()
      })
    }

    if let sleep = HKCategoryType.categoryType(forIdentifier: .sleepAnalysis) {
      group.enter()
      store.execute(HKSampleQuery(
        sampleType: sleep,
        predicate: predicate,
        limit: HKObjectQueryNoLimit,
        sortDescriptors: nil
      ) { _, samples, _ in
        let asleep = (samples as? [HKCategorySample] ?? []).filter {
          $0.value != HKCategoryValueSleepAnalysis.inBed.rawValue &&
          $0.value != HKCategoryValueSleepAnalysis.awake.rawValue
        }
        let minutes = asleep.reduce(0.0) { $0 + $1.endDate.timeIntervalSince($1.startDate) / 60 }
        set("sleep", ["minutes": minutes, "sessions": asleep.count])
        group.leave()
      })
    }

    group.enter()
    store.execute(HKSampleQuery(
      sampleType: HKObjectType.workoutType(),
      predicate: predicate,
      limit: HKObjectQueryNoLimit,
      sortDescriptors: nil
    ) { _, samples, _ in
      let workouts = samples as? [HKWorkout] ?? []
      set("workouts", [
        "minutes": workouts.reduce(0.0) { $0 + $1.duration / 60 },
        "sessions": workouts.count
      ])
      group.leave()
    })

    group.notify(queue: .global(qos: .userInitiated)) {
      lock.lock()
      let result = body
      lock.unlock()
      completion(result)
    }
  }
}
