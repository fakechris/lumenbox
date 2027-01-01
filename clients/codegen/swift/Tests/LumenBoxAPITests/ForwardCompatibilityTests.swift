// The contract package (clients/contract, INV-2217), decoded by the types swift-openapi-generator made from
// docs/api/v1.openapi.json with its default configuration: every real answer, every refusal, every live event,
// and each of them as a newer server sends it — a field this client does not know, a value of an open
// enumeration it does not list, a 64-bit integer past 2^32. Decoding never fails; an unknown value arrives as
// itself, for the app's own `.other(raw)`. The manifest says which schema each file is; a schema this table
// does not know fails the test, so a new resource is added here when the package gains it.
import Foundation
import HTTPTypes
import LumenBoxAPI
import OpenAPIRuntime
import XCTest

let contractDir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../../contract").standardized

struct Manifest: Decodable {
    struct File: Decodable { let path: String; let role: String; let schema: String?; let operationId: String? }
    let version: String
    let files: [File]
}

func read(_ path: String) throws -> Data { try Data(contentsOf: contractDir.appendingPathComponent(path)) }

let decoder: JSONDecoder = {
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = .iso8601
    return decoder
}()

func decode<T: Decodable>(_ type: T.Type, _ data: Data) throws -> Any { try decoder.decode(type, from: data) }

/// Every schema the package's examples are, and how this client decodes it.
let schemas: [String: (Data) throws -> Any] = [
    "Agent": { try decode(Components.Schemas.Agent.self, $0) },
    "AgentPage": { try decode(Components.Schemas.AgentPage.self, $0) },
    "AgentPauseAck": { try decode(Components.Schemas.AgentPauseAck.self, $0) },
    "Attachment": { try decode(Components.Schemas.Attachment.self, $0) },
    "AuthProviderList": { try decode(Components.Schemas.AuthProviderList.self, $0) },
    "Board": { try decode(Components.Schemas.Board.self, $0) },
    "Changes": { try decode(Components.Schemas.Changes.self, $0) },
    "Conversation": { try decode(Components.Schemas.Conversation.self, $0) },
    "ConversationEvent": { try decode(Components.Schemas.ConversationEvent.self, $0) },
    "ConversationPage": { try decode(Components.Schemas.ConversationPage.self, $0) },
    "ConversationStarted": { try decode(Components.Schemas.ConversationStarted.self, $0) },
    "DecisionAck": { try decode(Components.Schemas.DecisionAck.self, $0) },
    "Deliverable": { try decode(Components.Schemas.Deliverable.self, $0) },
    "DesktopClipboardRequest": { try decode(Components.Schemas.DesktopClipboardRequest.self, $0) },
    "DesktopClipboardResult": { try decode(Components.Schemas.DesktopClipboardResult.self, $0) },
    "DesktopTicket": { try decode(Components.Schemas.DesktopTicket.self, $0) },
    "DeviceEnded": { try decode(Components.Schemas.DeviceEnded.self, $0) },
    "DevicePage": { try decode(Components.Schemas.DevicePage.self, $0) },
    "DevicePush": { try decode(Components.Schemas.DevicePush.self, $0) },
    "DevicePushRemoved": { try decode(Components.Schemas.DevicePushRemoved.self, $0) },
    "BoxList": { try decode(Components.Schemas.BoxList.self, $0) },
    "PushDiagnostics": { try decode(Components.Schemas.PushDiagnostics.self, $0) },
    "PushDispatch": { try decode(Components.Schemas.PushDispatch.self, $0) },
    "DeviceSignIn": { try decode(Components.Schemas.DeviceSignIn.self, $0) },
    "DeviceTokens": { try decode(Components.Schemas.DeviceTokens.self, $0) },
    "Error": { try decode(Components.Schemas._Error.self, $0) },
    "EventPage": { try decode(Components.Schemas.EventPage.self, $0) },
    "Fork": { try decode(Components.Schemas.Fork.self, $0) },
    "ForkCancelled": { try decode(Components.Schemas.ForkCancelled.self, $0) },
    "ForkList": { try decode(Components.Schemas.ForkList.self, $0) },
    "InboxAllowResult": { try decode(Components.Schemas.InboxAllowResult.self, $0) },
    "InboxPage": { try decode(Components.Schemas.InboxPage.self, $0) },
    "InboxReceipt": { try decode(Components.Schemas.InboxReceipt.self, $0) },
    "InboxReceiptPage": { try decode(Components.Schemas.InboxReceiptPage.self, $0) },
    "InboxReply": { try decode(Components.Schemas.InboxReply.self, $0) },
    "InboxReplyAck": { try decode(Components.Schemas.InboxReplyAck.self, $0) },
    "LedgerEvent": { try decode(Components.Schemas.LedgerEvent.self, $0) },
    "Me": { try decode(Components.Schemas.Me.self, $0) },
    "MessageExport": { try decode(Components.Schemas.MessageExport.self, $0) },
    "MessagePage": { try decode(Components.Schemas.MessagePage.self, $0) },
    "MessageSent": { try decode(Components.Schemas.MessageSent.self, $0) },
    "Meta": { try decode(Components.Schemas.Meta.self, $0) },
    "Notification": { try decode(Components.Schemas.Notification.self, $0) },
    "OAuthStarted": { try decode(Components.Schemas.OAuthStarted.self, $0) },
    "PairingCodeDescription": { try decode(Components.Schemas.PairingCodeDescription.self, $0) },
    "Routine": { try decode(Components.Schemas.Routine.self, $0) },
    "RoutinePage": { try decode(Components.Schemas.RoutinePage.self, $0) },
    "RoutineRunPage": { try decode(Components.Schemas.RoutineRunPage.self, $0) },
    "SendNow": { try decode(Components.Schemas.SendNow.self, $0) },
    "SkillPage": { try decode(Components.Schemas.SkillPage.self, $0) },
    "TemplatePage": { try decode(Components.Schemas.TemplatePage.self, $0) },
    "TurnStop": { try decode(Components.Schemas.TurnStop.self, $0) },
    "Upload": { try decode(Components.Schemas.Upload.self, $0) },
    "Work": { try decode(Components.Schemas.Work.self, $0) },
    "WorkChangePage": { try decode(Components.Schemas.WorkChangePage.self, $0) },
    "WorkPage": { try decode(Components.Schemas.WorkPage.self, $0) },
]

/// Answers every request with one file of the package, as a server would over HTTPS or the relay.
struct Canned: ClientTransport {
    let status: HTTPResponse.Status
    let path: String

    func send(_ request: HTTPRequest, body: HTTPBody?, baseURL: URL, operationID: String) async throws -> (HTTPResponse, HTTPBody?) {
        (HTTPResponse(status: status, headerFields: [.contentType: "application/json"]), HTTPBody(try read(path)))
    }
}

func client(_ status: HTTPResponse.Status, _ path: String) -> Client {
    Client(serverURL: URL(string: "https://box.example.test")!, transport: Canned(status: status, path: path))
}

let added = "added-later"

final class ForwardCompatibilityTests: XCTestCase {
    func testEveryExampleInThePackageDecodes() throws {
        let manifest = try decoder.decode(Manifest.self, from: read("manifest.json"))
        var decoded = 0
        for file in manifest.files where file.schema != nil {
            guard let decodeAs = schemas[file.schema!] else { return XCTFail("\(file.path) is a \(file.schema!), which this check does not decode yet: add it to `schemas`") }
            XCTAssertNoThrow(try decodeAs(read(file.path)), "\(file.path) (\(file.role)) does not decode as \(file.schema!)")
            decoded += 1
        }
        XCTAssertGreaterThan(decoded, 100, "every response, error, event and forward-compatibility example of \(manifest.version)")
    }

    // Through the generated client, as an app calls it: what a newer server's answers arrive as.
    func testAnInboxWithAKindThisClientDoesNotKnow() async throws {
        let page = try await client(.ok, "examples/forward-compat/listInbox.json").listInbox().ok.body.json
        XCTAssertTrue(page.items.allSatisfy { $0.kind == added }, "an inbox kind added later arrives as itself")
        XCTAssertFalse(page.items[0].title.isEmpty, "and still has its words, for the plain summary and the page link")
    }

    func testChangesOfATypeThisClientDoesNotKnow() async throws {
        let changes = try await client(.ok, "examples/forward-compat/getChanges.json").getChanges(query: .init(since: 0)).ok.body.json
        XCTAssertTrue(changes.items.allSatisfy { $0._type == added }, "a change type added later: the client skips or reloads, and never fails")
        XCTAssertEqual(changes.durableSeq, 9007199254740001, "a sequence past 2^32 decodes")
    }

    func testTheRealAnswersAreWhatTheServerSays() async throws {
        let me = try await client(.ok, "examples/responses/getMe.json").getMe().ok.body.json
        XCTAssertEqual(me.credential.kind, "personal")
        XCTAssertNotNil(me.credential.lastUsedAt, "a time to the second decodes with the default transcoder")
        let signedIn = try await client(.ok, "examples/responses/exchangeOAuthCode.json").exchangeOAuthCode(body: .json(.init(code: "c", codeVerifier: String(repeating: "v", count: 43), redirectUri: "lumenbox://oauth/callback", deviceName: "phone", platform: "ios"))).ok.body.json
        XCTAssertEqual(signedIn.status, "authenticated")
        XCTAssertEqual(signedIn.tokens?.tokenType, "Bearer")
    }

    func testANewerServersSignInAndTicket() async throws {
        let body = Components.Schemas.OAuthExchange(code: "c", codeVerifier: String(repeating: "v", count: 43), redirectUri: "lumenbox://oauth/callback", deviceName: "phone", platform: "ios")
        let signedIn = try await client(.ok, "examples/forward-compat/exchangeOAuthCode.json").exchangeOAuthCode(body: .json(body)).ok.body.json
        XCTAssertEqual(signedIn.status, added, "a sign-in status added later: the app shows the message and points to the web")
        let ticket = try await client(.ok, "examples/forward-compat/issueDesktopTicket.json").issueDesktopTicket(path: .init(agentId: "a7"), body: .json(.init(mode: "view"))).ok.body.json
        XCTAssertEqual(ticket.mode, added, "a mode added later arrives as itself; the app does not open it")
    }

    func testALiveEventOfAKindThisClientDoesNotKnow() throws {
        let event = try decoder.decode(Components.Schemas.ConversationEvent.self, from: read("examples/forward-compat/streamConversation.text.json"))
        XCTAssertEqual(event.kind, added, "skipped by the app, never a decoding failure")
    }

    func testAnErrorWithACodeThisClientDoesNotKnow() async throws {
        let answer = try await client(.unauthorized, "examples/forward-compat/error.json").getMe()
        guard case .unauthorized(let refusal) = answer else { return XCTFail("401 is the documented refusal: \(answer)") }
        let body = try refusal.body.json
        XCTAssertEqual(body.code, added)
        XCTAssertFalse(body.requestId.isEmpty)
    }
}
