# Fix the current Vercel deployment

I checked `https://godownpro.vercel.app/`. It is still serving the old page: there is no Forgot password button or Warehouse tab. I also checked `https://godownpro.vercel.app/api/otp/send`; it returns 404. The repository screenshot shows the OTP files uploaded at the root. Vercel only creates these routes when the files are inside `api/`.

## 1. Replace the deployed page

Open `apply_otp_to_index.html` in Chrome or Edge. Select the original `index.html` and click **Create patched index.html**. Upload the downloaded file as the repository root `index.html`, replacing the current one. The updater adds the visible Forgot password button and references the OTP bridge, warehouse module, modern theme, and fresh-login guard.

## 2. Put the API files in Vercel route folders

In GitHub or VS Code, create these folders and move the current files into them:

```text
lib/otp.js
api/otp/send.js
api/otp/verify.js
api/auth/password-reset.js
```

The root files named `otp.js`, `send.js`, `verify.js`, and `password-reset.js` do not create Vercel API routes. Use the matching files from this setup bundle in the locations above. After deployment, the route `GET /api/otp/send` should return 405 (the route exists and accepts POST), not 404.

## 3. Replace the other project files

Use the provided updated `package.json` with `firebase-admin` included. Keep these files at the project root beside `index.html`:

```text
force-login-each-load.js
firebase-auth-bridge.js
warehouse-operations.js
firebase-config.js
warehouse-modern-theme.css
package.json
```

The uploaded `firebase-config.js` still has `YOUR_...` placeholders in the live site. Replace them with the Firebase Web app config. Keep the Firebase service-account JSON, SMTP password, and OTP secret only in Vercel Environment Variables.

## 4. Redeploy

Commit the changes to the `main` branch connected to Vercel and push. In Vercel, check that the newest deployment is for that commit. Add all variables from `OTP_VERCEL_SETUP.md` and redeploy. The `SMTP_USER` address is the exact one supplied, `vishals1402200@gamil.com`; set `SMTP_HOST` to the provider that actually hosts that mailbox.

## 5. Check the result

The deployed login should show **Forgot password?**. After sign-in, the sidebar should include **Warehouse**. That tab includes material inward, delivery challans, A4 print, WhatsApp sharing, the live stock register, item ledgers, and settings. Login and password reset need working Firebase and SMTP configuration before an email code can arrive.
