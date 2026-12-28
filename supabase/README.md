# Cloud sync setup

1. Create a free project at supabase.com.
2. Run `migrations/0001_init.sql` in the SQL Editor.
3. In Authentication, enable Google, and put `{{ .Token }}` in the "Magic Link" and "Confirm signup" email templates so they contain the code. In the Email provider settings, set the email OTP length to 6 digits: the app's code field accepts exactly six.
4. Copy the project URL and publishable key into `.env` (see `.env.example`).
5. Add both as GitHub secrets `SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY`, so the keep-alive workflow can run.
6. Run "Keep Supabase awake" once by hand in the repository's Actions tab, and check that it returns 200.
