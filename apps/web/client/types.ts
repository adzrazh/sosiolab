export interface Brand {
  id: string;
  workspace_id: string;
  name: string;
  slug: string;
  description: string;
  timezone: string;
  color: string;
  is_demo: boolean;
  publishing_paused: boolean;
  archived_at: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface Identity {
  canInvite?: boolean;
  user: { id: string; email: string };
  workspace: { id: string; name: string; timezone: string };
  csrfToken: string;
  publishingPaused: true;
}
