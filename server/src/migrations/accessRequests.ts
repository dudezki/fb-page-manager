/**
 * People who asked for access from the sign-in page (Figma 68). A row lives until the super admin invites that
 * address or declines it (accessRequests.ts). One per address, so asking again changes nothing.
 */
export const accessRequestsMigration = `
CREATE TABLE access_requests (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email      text NOT NULL UNIQUE CHECK (email = lower(email)),
  name       text NOT NULL,
  pages      text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
`;
