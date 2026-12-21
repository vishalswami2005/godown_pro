# Email OTP login and password reset on Vercel

This adds a six-digit email code after every password sign-in and a code-based Firebase password reset. OTP records are stored in Firestore, so the send and verify calls can run in separate Vercel Function instances. Codes expire after 10 minutes, allow up to five guesses, and resend is limited to once per minute per email. Requests are also limited per IP.

## 1. Add the files

Keep the existing `index.html` and add these files to the same project:

```text
firebase-auth-bridge.js
firebase-config.js
lib/otp.js
api/otp/send.js
api/otp/verify.js
api/auth/password-reset.js
```

In the existing `index.html`, add this line after the main inline application module and before `</body>`:

```html
<script type="module" src="./firebase-auth-bridge.js"></script>
```

Fill in `firebase-config.js` with the Web app config from Firebase Console → Project settings → Your apps. It is public browser config; never put a service-account private key in this file.

## 2. Configure Firebase

Enable Authentication → Sign-in method → Email/Password. Create a Firestore database and add the website’s Firebase web domain under Authentication → Settings → Authorized domains.

The existing per-user Firestore rules in the Godown Pro Backup & Sync page should remain in place. The new server-only collections are outside that rule path, so browser clients cannot read or change OTP records. Do not publish permissive Firestore rules.

For server access, create a Firebase service account with permission to manage Firebase Authentication and read/write Firestore. Copy its JSON privately; do not commit it or send it in chat.

## 3. Install the server dependency

From the project folder in the VS Code terminal, run:

```powershell
npm install firebase-admin
```

This keeps the existing `nodemailer` dependency and adds Firebase Admin for the Vercel Functions. Commit the updated `package.json` and `package-lock.json`.

## 4. Add Vercel environment variables

In Vercel, open the project’s **Settings → Environment Variables**. Add these values for every environment where you want OTP enabled, then redeploy:

```text
FIREBASE_SERVICE_ACCOUNT = the complete Firebase service-account JSON
OTP_SECRET = a random secret with at least 32 characters
SMTP_HOST = the SMTP server for the sender mailbox
SMTP_PORT = the SMTP port (usually 465 or 587)
SMTP_USER = vishals1402200@gamil.com
SMTP_PASS = the SMTP provider’s app password or SMTP password
MAIL_FROM = Godown Pro <vishals1402200@gamil.com>
```

Generate `OTP_SECRET` locally with Node.js:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

The sender address above is the exact address you supplied. Its domain is `gamil.com`, so use SMTP settings for the provider that actually hosts that mailbox. The existing `smtp.gmail.com` setting works only if that mailbox is hosted by Google; it will not make a non-Gmail mailbox send mail. Never put `SMTP_PASS`, `OTP_SECRET`, or the service-account JSON in GitHub or in browser files.

## 5. Deploy and use

Push the changes to GitHub and redeploy the project on Vercel. A sign-in now checks the email/password, sends a one-time code, and only opens the app after the code is verified. **Forgot password?** sends a reset code; the user enters that code and a new password, which the server applies to Firebase Authentication.

Existing device-only accounts must first sign in on their original device while online. That first successful login creates the Firebase account and syncs its local inventory. Afterward, the same email and password can be used on other devices.

If email sending fails, check Vercel Function logs and verify the SMTP host, port, sender mailbox, and app password. Keep the existing `server.js` out of the Vercel OTP path; Vercel uses the new `api/` functions.
