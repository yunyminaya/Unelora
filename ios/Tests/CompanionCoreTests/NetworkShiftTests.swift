import XCTest
@testable import CompanionCore

final class NetworkShiftTests: XCTestCase {
    func testTheFirstNetworkIsTheOneTheStreamOpenedOn() {
        var shift = NetworkShift()
        XCTAssertFalse(shift.shouldRedial(on: .wifi))
        XCTAssertFalse(shift.shouldRedial(on: .wifi))
    }

    func testLeavingWifiForCellularRedials() {
        var shift = NetworkShift()
        _ = shift.shouldRedial(on: .wifi)
        XCTAssertTrue(shift.shouldRedial(on: .cellular))
        XCTAssertFalse(shift.shouldRedial(on: .cellular))
    }

    func testLosingTheNetworkWaitsAndItsReturnRedials() {
        var shift = NetworkShift()
        _ = shift.shouldRedial(on: .wifi)
        XCTAssertFalse(shift.shouldRedial(on: .none))
        XCTAssertTrue(shift.shouldRedial(on: .wifi))
    }
}
