const tokenKey = 'devpulse_token';
const userKey = 'devpulse_user';
const authError = document.getElementById('auth-error');
const loginTab = document.getElementById('tab-login');
const registerTab = document.getElementById('tab-register');
const loginForm = document.getElementById('login-form');
const registerForm = document.getElementById('register-form');

if (localStorage.getItem(tokenKey)) {
  window.location.replace('/dashboard.html');
}

function showError(message) {
  authError.textContent = message;
  authError.classList.add('error');
}

function clearError() {
  authError.textContent = '';
  authError.classList.remove('error');
}

function showForm(formName) {
  const isLogin = formName === 'login';
  clearError();
  loginForm.hidden = !isLogin;
  registerForm.hidden = isLogin;
  loginTab.classList.toggle('active', isLogin);
  registerTab.classList.toggle('active', !isLogin);
  loginTab.setAttribute('aria-selected', String(isLogin));
  registerTab.setAttribute('aria-selected', String(!isLogin));
}

loginTab.addEventListener('click', () => showForm('login'));
registerTab.addEventListener('click', () => showForm('register'));

async function submitAuthForm(form, endpoint, getPayload) {
  clearError();
  const submitButton = form.querySelector('button[type="submit"]');
  submitButton.disabled = true;

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(getPayload())
    });
    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      throw new Error(data.error || 'Unable to authenticate.');
    }
    if (!data.token || !data.user) {
      throw new Error('The server returned an invalid login response.');
    }

    localStorage.setItem(tokenKey, data.token);
    localStorage.setItem(userKey, JSON.stringify(data.user));
    window.location.assign('/dashboard.html');
  } catch (error) {
    showError(error.message || 'Unable to reach the DevPulse server.');
  } finally {
    submitButton.disabled = false;
  }
}

loginForm.addEventListener('submit', (event) => {
  event.preventDefault();
  submitAuthForm(loginForm, '/api/auth/login', () => ({
    email: document.getElementById('login-email').value.trim(),
    password: document.getElementById('login-password').value
  }));
});

registerForm.addEventListener('submit', (event) => {
  event.preventDefault();
  submitAuthForm(registerForm, '/api/auth/register', () => ({
    full_name: document.getElementById('reg-name').value.trim(),
    email: document.getElementById('reg-email').value.trim(),
    password: document.getElementById('reg-password').value
  }));
});
