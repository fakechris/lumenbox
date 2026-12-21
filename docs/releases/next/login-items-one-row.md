section: Fixed
A local macOS build no longer leaves another LumenBox row in Login Items on every update. The build signs with the machine's own certificate, so macOS keeps one row; rows left by earlier builds are removed in one go with `npm run mac:login-items -- --clean`.
