section: Fixed
inv: INV-2856

The status chip on a chat channel in Settings now shows the channel's real connection. While a DingTalk or Feishu connection is lost and being retried, or Telegram cannot be reached, the chip says "Reconnecting" instead of "Connected", and it goes back to "Connected" when the connection returns. The chip also updates by itself while the page is open, so there is no need to reopen Settings to see the change.
