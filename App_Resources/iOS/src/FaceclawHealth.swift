import Foundation
import HealthKit

/// Step counts from Apple Health, for Faceclaw's Health card and app (app/native/apple-health.ios.ts).
/// Reads only; asks once (iOS remembers the answer, changed in the Health app's Sharing settings).
@objc(FaceclawHealth) @objcMembers @MainActor
public class FaceclawHealth: NSObject {
  private let store = HKHealthStore()

  public static func isAvailable() -> Bool {
    HKHealthStore.isHealthDataAvailable()
  }

  /// Ask to read steps. `completion(nil)` once asked (iOS doesn't say whether reading was allowed), else why not.
  public func requestSteps(completion: @escaping (String?) -> Void) {
    guard let steps = HKObjectType.quantityType(forIdentifier: .stepCount) else {
      completion("Steps are not available on this iPhone.")
      return
    }
    store.requestAuthorization(toShare: nil, read: [steps]) { _, error in
      let message = error?.localizedDescription
      Task { @MainActor in completion(message) }
    }
  }

  /// Hourly step totals since `startMs` (ms since 1970): JSON `[[hourStartMs, steps], ...]`, or an error.
  public func hourlySteps(since startMs: Double, completion: @escaping (String?, String?) -> Void) {
    guard let steps = HKQuantityType.quantityType(forIdentifier: .stepCount) else {
      completion(nil, "Steps are not available on this iPhone.")
      return
    }
    let start = Date(timeIntervalSince1970: startMs / 1000)
    let end = Date()
    let predicate = HKQuery.predicateForSamples(withStart: start, end: end, options: .strictStartDate)
    var hour = DateComponents()
    hour.hour = 1
    let query = HKStatisticsCollectionQuery(quantityType: steps, quantitySamplePredicate: predicate,
                                            options: .cumulativeSum, anchorDate: start, intervalComponents: hour)
    query.initialResultsHandler = { _, results, error in
      var rows: [[Double]] = []
      results?.enumerateStatistics(from: start, to: end) { statistics, _ in
        if let sum = statistics.sumQuantity() {
          rows.append([statistics.startDate.timeIntervalSince1970 * 1000, sum.doubleValue(for: HKUnit.count())])
        }
      }
      let json = (try? JSONSerialization.data(withJSONObject: rows)).flatMap { String(data: $0, encoding: .utf8) }
      let message = error?.localizedDescription
      Task { @MainActor in completion(json, message) }
    }
    store.execute(query)
  }

  // MARK: - Everything the Health app on the glasses shows

  /// The hourly metrics by name (app/native/apple-health.ios.ts keeps the same names), with
  /// their unit and whether an hour is a sum (steps, energy) or a measurement (min/max/avg).
  private static let hourlyTypes: [String: (HKQuantityTypeIdentifier, HKUnit, Bool)] = [
    "steps": (.stepCount, .count(), true),
    "calories": (.activeEnergyBurned, .kilocalorie(), true),
    "heartRate": (.heartRate, HKUnit.count().unitDivided(by: .minute()), false),
    "spo2": (.oxygenSaturation, .percent(), false),
    "hrv": (.heartRateVariabilitySDNN, .secondUnit(with: .milli), false),
  ]

  /// Ask to read all of them and sleep. `completion(nil)` once asked (iOS doesn't say what was allowed), else why not.
  public func requestAll(completion: @escaping (String?) -> Void) {
    var types = Set<HKObjectType>()
    for (identifier, _, _) in Self.hourlyTypes.values {
      if let type = HKObjectType.quantityType(forIdentifier: identifier) { types.insert(type) }
    }
    if let sleep = HKObjectType.categoryType(forIdentifier: .sleepAnalysis) { types.insert(sleep) }
    store.requestAuthorization(toShare: nil, read: types) { _, error in
      let message = error?.localizedDescription
      Task { @MainActor in completion(message) }
    }
  }

  /// One metric by the hour since `startMs`: JSON `[[hourStartMs, min, max, avg, sum], ...]`, or an error.
  /// Hours without data are left out; SpO2 comes as a percentage (0-100).
  public func hourly(_ metric: String, since startMs: Double, completion: @escaping (String?, String?) -> Void) {
    guard let entry = Self.hourlyTypes[metric],
          let type = HKQuantityType.quantityType(forIdentifier: entry.0) else {
      completion(nil, "\(metric) is not available on this iPhone.")
      return
    }
    let unit = entry.1
    let cumulative = entry.2
    let start = Date(timeIntervalSince1970: startMs / 1000)
    let end = Date()
    let predicate = HKQuery.predicateForSamples(withStart: start, end: end, options: .strictStartDate)
    var hour = DateComponents()
    hour.hour = 1
    let options: HKStatisticsOptions = cumulative ? .cumulativeSum : [.discreteAverage, .discreteMin, .discreteMax]
    let scale = metric == "spo2" ? 100.0 : 1.0
    let query = HKStatisticsCollectionQuery(quantityType: type, quantitySamplePredicate: predicate,
                                            options: options, anchorDate: start, intervalComponents: hour)
    query.initialResultsHandler = { _, results, error in
      var rows: [[Double]] = []
      results?.enumerateStatistics(from: start, to: end) { statistics, _ in
        let at = statistics.startDate.timeIntervalSince1970 * 1000
        if cumulative {
          if let sum = statistics.sumQuantity()?.doubleValue(for: unit) { rows.append([at, sum, sum, sum, sum]) }
        } else if let avg = statistics.averageQuantity()?.doubleValue(for: unit) {
          let low = statistics.minimumQuantity()?.doubleValue(for: unit) ?? avg
          let high = statistics.maximumQuantity()?.doubleValue(for: unit) ?? avg
          rows.append([at, low * scale, high * scale, avg * scale, avg * scale])
        }
      }
      let json = (try? JSONSerialization.data(withJSONObject: rows)).flatMap { String(data: $0, encoding: .utf8) }
      let message = error?.localizedDescription
      Task { @MainActor in completion(json, message) }
    }
    store.execute(query)
  }

  /// Sleep since `startMs`: JSON `[[startMs, endMs, stage], ...]` with HKCategoryValueSleepAnalysis
  /// raw values (0 in bed, 1 asleep, 2 awake, 3 core, 4 deep, 5 REM), oldest first, or an error.
  public func sleepSamples(since startMs: Double, completion: @escaping (String?, String?) -> Void) {
    guard let type = HKObjectType.categoryType(forIdentifier: .sleepAnalysis) else {
      completion(nil, "Sleep is not available on this iPhone.")
      return
    }
    let start = Date(timeIntervalSince1970: startMs / 1000)
    let predicate = HKQuery.predicateForSamples(withStart: start, end: Date(), options: [])
    let order = [NSSortDescriptor(key: HKSampleSortIdentifierStartDate, ascending: true)]
    let query = HKSampleQuery(sampleType: type, predicate: predicate, limit: HKObjectQueryNoLimit, sortDescriptors: order) { _, samples, error in
      let rows: [[Double]] = (samples as? [HKCategorySample] ?? []).map {
        [$0.startDate.timeIntervalSince1970 * 1000, $0.endDate.timeIntervalSince1970 * 1000, Double($0.value)]
      }
      let json = (try? JSONSerialization.data(withJSONObject: rows)).flatMap { String(data: $0, encoding: .utf8) }
      let message = error?.localizedDescription
      Task { @MainActor in completion(json, message) }
    }
    store.execute(query)
  }
}
