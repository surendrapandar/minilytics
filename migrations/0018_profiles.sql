-- The name the dashboard greets its owner by, set on the account page. user_id is 'admin' when self-hosted,
-- users.id when hosted (where it wins over the Google name, which each sign-in rewrites).
CREATE TABLE profiles (
  user_id TEXT PRIMARY KEY,
  name TEXT
);
