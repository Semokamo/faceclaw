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
}
