// ---- names few files use, of node:net ----
// Closes at once, with a RST.
function __tcpResetAndDestroy() {
  if (this.connecting) { this.once('connect', () => this.resetAndDestroy()); return this; }
  if (this._tcpId === null || this._tcpNativeClosed) { this.destroy(__streamError('ERR_SOCKET_CLOSED', 'Socket is closed')); return this; }
  __tcpNative('resetOnClose', { id: this._tcpId });
  this.resetAndClosing = true;
  return this.destroy();
}
Object.defineProperty(__TcpSocket.prototype, 'resetAndDestroy', { value: __tcpResetAndDestroy, writable: true, configurable: true });
