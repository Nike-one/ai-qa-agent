document.addEventListener('DOMContentLoaded', () => {
  const form = document.getElementById('login');
  const flash = document.getElementById('flash');
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const user = form.username.value.trim();
    const pass = form.password.value;
    flash.textContent = user === 'tomsmith' && pass === 'SuperSecretPassword!'
      ? 'You logged into a secure area!'
      : 'Your username or password is invalid!';
  });
  document.getElementById('year').textContent = String(new Date().getFullYear());
});
