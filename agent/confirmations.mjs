import { randomUUID } from 'node:crypto';
import { signApproval } from './approval-proof.mjs';

// Only the authenticated UI decision endpoint can resolve this gate. Chat text and
// model tool arguments never constitute operator confirmation.
export class ConfirmationGate {
  constructor({ record, secret, signal, onMessage, persist, waitMs = 300000 }) {
    Object.assign(this, { record, secret, signal, onMessage, persist, waitMs });
    this.pending = null;
  }
  async request({ toolName, toolTitle, arguments: args, preview }) {
    this.signal.throwIfAborted();
    if (this.pending) throw new Error('当前已有操作等待确认');
    const approval = { id: randomUUID(), toolName, toolTitle, arguments: structuredClone(args),
      ...(preview ? { preview: structuredClone(preview) } : {}),
      expiresAt: new Date(Date.now() + this.waitMs).toISOString(), status: 'pending' };
    this.onMessage('approval', '请核对本次操作，确认后才会执行。', { approval });
    let resolve, reject;
    const decision = new Promise((yes, no) => { resolve = yes; reject = no; });
    // A stop can arrive while the initial persistence is still in flight.
    void decision.catch(() => {});
    const pending = { approval, resolve, reject, settling: false };
    this.pending = pending;
    const cancel = () => { void this.finish(pending, 'cancelled').catch(() => {}); };
    const timer = setTimeout(() => { void this.finish(pending, 'expired').catch(() => {}); }, this.waitMs);
    timer.unref();
    this.signal.addEventListener('abort', cancel, { once: true });
    try { await this.persist(); this.signal.throwIfAborted(); return await decision; }
    finally {
      clearTimeout(timer); this.signal.removeEventListener('abort', cancel);
      if (approval.status === 'pending') { approval.status = 'cancelled'; approval.decidedAt = new Date().toISOString(); await this.persist().catch(() => {}); }
      if (this.pending === pending) this.pending = null;
    }
  }
  async decide(id, decision) {
    if (!['approve', 'reject'].includes(decision)) throw new Error('请选择确认或拒绝');
    const pending = this.pending;
    if (!pending || pending.approval.id !== id || pending.settling || pending.approval.status !== 'pending') throw new Error('确认请求已处理或不存在，请刷新会话');
    if (this.signal.aborted || Date.parse(pending.approval.expiresAt) <= Date.now()) {
      await this.finish(pending, this.signal.aborted ? 'cancelled' : 'expired');
      throw new Error('确认请求已过期或已停止，请重新发起');
    }
    await this.finish(pending, decision === 'approve' ? 'approved' : 'rejected');
  }
  async finish(pending, status) {
    if (pending.settling) return;
    pending.settling = true;
    pending.approval.status = status;
    pending.approval.decidedAt = new Date().toISOString();
    try {
      await this.persist();
      if (status !== 'approved') {
        pending.reject(new Error(status === 'rejected' ? '操作员拒绝了本次操作；没有执行，不得更换参数再次请求或自动重试' : status === 'expired' ? '本次确认已过期，没有执行' : '本次确认已取消，没有执行'));
        return;
      }
      this.signal.throwIfAborted();
      const proof = await signApproval({ secret: this.secret, sessionId: this.record.id, toolName: pending.approval.toolName,
        arguments: pending.approval.arguments, approvalId: pending.approval.id, expiresAt: Date.now() + 60000 });
      this.signal.throwIfAborted();
      pending.resolve(proof);
    } catch (error) { pending.reject(error); throw error; }
  }
}
