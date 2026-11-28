import { useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { Alert, Box, Button, CircularProgress, TextField, Typography } from '@mui/material';
import { redeemSignInLink, resolveSignInLink } from '../api.js';
import { rememberSession, cableEndpoint } from '../session.js';
import { buildStamp, buildStampDetail } from '../buildStamp.js';
import { tellWorker } from './useWorker.js';

async function readQr(file) {
  const { default: decodeQr } = await import('jsqr');
  const image = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 1600 / Math.max(image.width, image.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
    const result = decodeQr(data, width, height);
    if (!result) throw new Error('No QR code found. Try an image that shows the whole code.');
    return result.data;
  } finally {
    image.close();
  }
}

function serverPermission(domain) {
  return { origins: [`https://${new URL(domain).hostname}/*`] };
}

export default function LoginPage() {
  const navigate = useNavigate();
  const input = useRef(null);
  const [link, setLink] = useState('');
  const [pending, setPending] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const completeSignIn = async (signInLink) => {
    setPending(null);
    const data = await redeemSignInLink(signInLink);
    const { domain } = signInLink;
    rememberSession(domain, { token: data.token, userUuid: data.user.uuid });
    tellWorker({ event: 'login', data: { ...data, user_uuid: data.user.uuid }, domain, cable: cableEndpoint() });
    navigate('/main', { state: { user: data.user } });
  };

  const runSignIn = async (action) => {
    if (loading) return;
    setLoading(true);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(err.message || 'Sign-in failed. Try a new link or QR code.');
    } finally {
      setLoading(false);
    }
  };

  const signIn = (file) => runSignIn(async () => {
    setPending(null);
    const signInLink = await resolveSignInLink(file ? await readQr(file) : link);
    if (chrome.permissions && !(await chrome.permissions.contains(serverPermission(signInLink.domain)))) {
      setPending(signInLink);
      return;
    }
    await completeSignIn(signInLink);
  });

  const approveServer = () => runSignIn(async () => {
    const granted = await chrome.permissions.request(serverPermission(pending.domain));
    if (!granted) throw new Error('Allow access to your server to finish signing in.');
    await completeSignIn(pending);
  });

  return (
    <Box sx={{ width: 380, boxSizing: 'border-box', minHeight: 360, px: 4, py: 4, bgcolor: 'background.paper', display: 'flex', flexDirection: 'column' }}>
      <Typography component="h1" sx={{ fontWeight: 600, fontSize: '1.6rem', textAlign: 'center', color: '#1a2b4c', mb: 1 }}>
        Sign in
      </Typography>
      <Typography variant="body2" sx={{ textAlign: 'center', color: 'text.secondary', mb: 3 }}>
        Paste your one-time sign-in link or use a QR image from Admin → Users → Sign-in QR.
      </Typography>

      {error && (
        <Alert severity="error" sx={{ mb: 2 }} data-testid="login-error">{error}</Alert>
      )}

      <Box component="form" noValidate onSubmit={(event) => { event.preventDefault(); void signIn(); }}>
        <TextField
          name="sign-in-link"
          label="Sign-in link"
          value={link}
          onChange={(event) => { setError(''); setPending(null); setLink(event.target.value); }}
          onPaste={(event) => {
            const image = Array.from(event.clipboardData.files).find((file) => file.type.startsWith('image/'));
            if (image) { event.preventDefault(); void signIn(image); }
          }}
          fullWidth
          autoFocus
          autoComplete="off"
          disabled={loading}
          inputProps={{ spellCheck: false }}
        />
        <Button
          type="submit"
          variant="contained"
          fullWidth
          size="large"
          disabled={loading || !link.trim()}
          startIcon={loading ? <CircularProgress size={20} color="inherit" /> : null}
          sx={{ mt: 2, py: 1.25, fontWeight: 600, textTransform: 'none', borderRadius: 2 }}
        >
          {loading ? 'Signing in…' : 'Sign in'}
        </Button>
        {pending && (
          <Box sx={{ mt: 2 }}>
            <Typography variant="body2">Allow Chrome to connect to {pending.domain}.</Typography>
            <Button fullWidth variant="outlined" disabled={loading} onClick={approveServer} sx={{ mt: 1, textTransform: 'none' }}>
              Allow server access
            </Button>
          </Box>
        )}
        <Button fullWidth disabled={loading} onClick={() => input.current.click()} sx={{ mt: 1, textTransform: 'none' }}>
          Use QR image
        </Button>
        <input
          ref={input}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          aria-label="Sign-in QR image"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void signIn(file);
          }}
        />
      </Box>

      <Typography title={buildStampDetail()} data-testid="build-stamp"
        sx={{ mt: 'auto', pt: 3, textAlign: 'center', fontSize: 11, letterSpacing: '0.04em', color: 'text.disabled', userSelect: 'text' }}>
        {buildStamp()}
      </Typography>
    </Box>
  );
}
