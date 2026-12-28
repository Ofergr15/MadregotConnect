import { vi } from 'vitest';

/** Runs before every test file: `send_approval_gate` is read as off. The tests of the gate read it for real (`vi.unmock`). */
vi.mock('@/lib/notifications/send-approval-switch', () => ({ readApprovalSwitch: async () => false }));
