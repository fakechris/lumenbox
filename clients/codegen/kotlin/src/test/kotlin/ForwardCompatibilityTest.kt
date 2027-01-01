// The contract package (clients/contract, INV-2217), decoded with the models and the serializer openapi-generator made
// from docs/api/v1.openapi.json: every real answer, refusal and live event, and each as a newer server sends it — a field
// the client does not know is ignored, a value of an open enumeration it does not know arrives as itself, for the app's own
// OpenEnum.Other(raw), and a 64-bit integer past 2^32 decodes. The manifest says which schema each file is; one this table
// does not know fails the test, so a new resource is added here when the package gains it.
import com.lumenopen.lumenbox.generated.infrastructure.Serializer
import com.lumenopen.lumenbox.generated.models.Agent
import com.lumenopen.lumenbox.generated.models.AgentPage
import com.lumenopen.lumenbox.generated.models.AgentPauseAck
import com.lumenopen.lumenbox.generated.models.Attachment
import com.lumenopen.lumenbox.generated.models.AuthProviderList
import com.lumenopen.lumenbox.generated.models.Board
import com.lumenopen.lumenbox.generated.models.Changes
import com.lumenopen.lumenbox.generated.models.Conversation
import com.lumenopen.lumenbox.generated.models.ConversationEvent
import com.lumenopen.lumenbox.generated.models.ConversationPage
import com.lumenopen.lumenbox.generated.models.ConversationStarted
import com.lumenopen.lumenbox.generated.models.DecisionAck
import com.lumenopen.lumenbox.generated.models.Deliverable
import com.lumenopen.lumenbox.generated.models.DesktopClipboardRequest
import com.lumenopen.lumenbox.generated.models.DesktopClipboardResult
import com.lumenopen.lumenbox.generated.models.DesktopTicket
import com.lumenopen.lumenbox.generated.models.BoxList
import com.lumenopen.lumenbox.generated.models.InboxReceipt
import com.lumenopen.lumenbox.generated.models.InboxReceiptPage
import com.lumenopen.lumenbox.generated.models.DeviceEnded
import com.lumenopen.lumenbox.generated.models.DevicePage
import com.lumenopen.lumenbox.generated.models.DevicePush
import com.lumenopen.lumenbox.generated.models.DevicePushRemoved
import com.lumenopen.lumenbox.generated.models.PushDiagnostics
import com.lumenopen.lumenbox.generated.models.PushDispatch
import com.lumenopen.lumenbox.generated.models.DeviceSignIn
import com.lumenopen.lumenbox.generated.models.DeviceTokens
import com.lumenopen.lumenbox.generated.models.EventPage
import com.lumenopen.lumenbox.generated.models.Fork
import com.lumenopen.lumenbox.generated.models.ForkCancelled
import com.lumenopen.lumenbox.generated.models.ForkList
import com.lumenopen.lumenbox.generated.models.InboxAllowResult
import com.lumenopen.lumenbox.generated.models.InboxPage
import com.lumenopen.lumenbox.generated.models.InboxReply
import com.lumenopen.lumenbox.generated.models.InboxReplyAck
import com.lumenopen.lumenbox.generated.models.LedgerEvent
import com.lumenopen.lumenbox.generated.models.Me
import com.lumenopen.lumenbox.generated.models.MessageExport
import com.lumenopen.lumenbox.generated.models.MessagePage
import com.lumenopen.lumenbox.generated.models.MessageSent
import com.lumenopen.lumenbox.generated.models.Meta
import com.lumenopen.lumenbox.generated.models.Notification
import com.lumenopen.lumenbox.generated.models.OAuthStarted
import com.lumenopen.lumenbox.generated.models.PairingCodeDescription
import com.lumenopen.lumenbox.generated.models.Routine
import com.lumenopen.lumenbox.generated.models.RoutinePage
import com.lumenopen.lumenbox.generated.models.RoutineRunPage
import com.lumenopen.lumenbox.generated.models.SendNow
import com.lumenopen.lumenbox.generated.models.SkillPage
import com.lumenopen.lumenbox.generated.models.TemplatePage
import com.lumenopen.lumenbox.generated.models.TurnStop
import com.lumenopen.lumenbox.generated.models.Upload
import com.lumenopen.lumenbox.generated.models.Work
import com.lumenopen.lumenbox.generated.models.WorkChangePage
import com.lumenopen.lumenbox.generated.models.WorkPage
import com.lumenopen.lumenbox.generated.models.Error as ApiError
import kotlinx.serialization.KSerializer
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue
import kotlin.test.fail

class ForwardCompatibilityTest {
    private fun read(path: String) = File("../../contract/$path").readText()
    private val json = Serializer.kotlinxSerializationJson
    private val added = "added-later"

    private val schemas: Map<String, KSerializer<*>> = mapOf(
        "Agent" to Agent.serializer(),
        "AgentPage" to AgentPage.serializer(),
        "AgentPauseAck" to AgentPauseAck.serializer(),
        "Attachment" to Attachment.serializer(),
        "AuthProviderList" to AuthProviderList.serializer(),
        "Board" to Board.serializer(),
        "Changes" to Changes.serializer(),
        "Conversation" to Conversation.serializer(),
        "ConversationEvent" to ConversationEvent.serializer(),
        "ConversationPage" to ConversationPage.serializer(),
        "ConversationStarted" to ConversationStarted.serializer(),
        "DecisionAck" to DecisionAck.serializer(),
        "Deliverable" to Deliverable.serializer(),
        "DesktopClipboardRequest" to DesktopClipboardRequest.serializer(),
        "DesktopClipboardResult" to DesktopClipboardResult.serializer(),
        "DesktopTicket" to DesktopTicket.serializer(),
        "DeviceEnded" to DeviceEnded.serializer(),
        "DevicePage" to DevicePage.serializer(),
        "DevicePush" to DevicePush.serializer(),
        "BoxList" to BoxList.serializer(),
        "DevicePushRemoved" to DevicePushRemoved.serializer(),
        "PushDiagnostics" to PushDiagnostics.serializer(),
        "PushDispatch" to PushDispatch.serializer(),
        "DeviceSignIn" to DeviceSignIn.serializer(),
        "DeviceTokens" to DeviceTokens.serializer(),
        "EventPage" to EventPage.serializer(),
        "Fork" to Fork.serializer(),
        "ForkCancelled" to ForkCancelled.serializer(),
        "ForkList" to ForkList.serializer(),
        "InboxAllowResult" to InboxAllowResult.serializer(),
        "InboxPage" to InboxPage.serializer(),
        "InboxReceipt" to InboxReceipt.serializer(),
        "InboxReceiptPage" to InboxReceiptPage.serializer(),
        "InboxReply" to InboxReply.serializer(),
        "InboxReplyAck" to InboxReplyAck.serializer(),
        "LedgerEvent" to LedgerEvent.serializer(),
        "Me" to Me.serializer(),
        "MessageExport" to MessageExport.serializer(),
        "MessagePage" to MessagePage.serializer(),
        "MessageSent" to MessageSent.serializer(),
        "Meta" to Meta.serializer(),
        "Notification" to Notification.serializer(),
        "OAuthStarted" to OAuthStarted.serializer(),
        "PairingCodeDescription" to PairingCodeDescription.serializer(),
        "Routine" to Routine.serializer(),
        "RoutinePage" to RoutinePage.serializer(),
        "RoutineRunPage" to RoutineRunPage.serializer(),
        "SendNow" to SendNow.serializer(),
        "SkillPage" to SkillPage.serializer(),
        "TemplatePage" to TemplatePage.serializer(),
        "TurnStop" to TurnStop.serializer(),
        "Upload" to Upload.serializer(),
        "Work" to Work.serializer(),
        "WorkChangePage" to WorkChangePage.serializer(),
        "WorkPage" to WorkPage.serializer(),
        "Error" to ApiError.serializer(),
    )

    @Test fun everyExampleInThePackageDecodes() {
        val manifest = json.parseToJsonElement(read("manifest.json")).jsonObject
        var decoded = 0
        for (file in manifest["files"]!!.jsonArray) {
            val entry = file.jsonObject
            val schema = entry["schema"]?.jsonPrimitive?.content ?: continue
            val path = entry["path"]!!.jsonPrimitive.content
            val serializer = schemas[schema] ?: fail("$path is a $schema, which this check does not decode yet: add it to schemas")
            try { json.decodeFromString(serializer, read(path)) } catch (e: Exception) { fail("$path does not decode as $schema: ${e.message}") }
            decoded += 1
        }
        assertTrue(decoded > 100, "every response, error, event and forward-compatibility example")
    }

    @Test fun anInboxWithAKindThisClientDoesNotKnow() {
        val page = json.decodeFromString(InboxPage.serializer(), read("examples/forward-compat/listInbox.json"))
        assertTrue(page.items.all { it.kind == added }, "an inbox kind added later arrives as itself")
        assertTrue(page.items.first().title.isNotEmpty(), "and still has its words")
    }

    @Test fun changesOfATypeThisClientDoesNotKnow() {
        val changes = json.decodeFromString(Changes.serializer(), read("examples/forward-compat/getChanges.json"))
        assertTrue(changes.items.all { it.type == added })
        assertEquals(9007199254740001L, changes.durableSeq, "a sequence past 2^32 decodes")
    }

    @Test fun theRealAnswersAreWhatTheServerSays() {
        val me = json.decodeFromString(Me.serializer(), read("examples/responses/getMe.json"))
        assertEquals("personal", me.credential.kind)
        assertNotNull(me.credential.lastUsedAt)
        val signedIn = json.decodeFromString(DeviceSignIn.serializer(), read("examples/responses/exchangeOAuthCode.json"))
        assertEquals("authenticated", signedIn.status)
        assertEquals("Bearer", signedIn.tokens?.tokenType)
    }

    @Test fun aNewerServersSignInTicketAndEvent() {
        assertEquals(added, json.decodeFromString(DeviceSignIn.serializer(), read("examples/forward-compat/exchangeOAuthCode.json")).status)
        assertEquals(added, json.decodeFromString(DesktopTicket.serializer(), read("examples/forward-compat/issueDesktopTicket.json")).mode)
        assertEquals(added, json.decodeFromString(ConversationEvent.serializer(), read("examples/forward-compat/streamConversation.text.json")).kind)
    }

    @Test fun anErrorWithACodeThisClientDoesNotKnow() {
        val error = json.decodeFromString(ApiError.serializer(), read("examples/forward-compat/error.json"))
        assertEquals(added, error.code)
    }
}
