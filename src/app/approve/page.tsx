import { redirect } from 'next/navigation';

/** Item 142: the short address in the push about a group message that waits for the owner's approval. */
export default function Approve() {
  redirect('/dashboard/staff/send-approvals');
}
