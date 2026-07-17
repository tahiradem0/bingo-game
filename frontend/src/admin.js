import api from './api.js';
import { showToast } from './utils.js';

let controlsBound = false;

const attemptLogin = async (secret) => {
  localStorage.setItem('ADMIN_SECRET', secret);
  try {
    const { data: stats } = await api.get('/admin/stats');
    
    document.getElementById('login-screen').style.display = 'none';
    document.getElementById('app').style.display = 'block';
    
    renderStats(stats);
    fetchHistory();
    if (!controlsBound) bindControls();
  } catch (error) {
    localStorage.removeItem('ADMIN_SECRET');
    document.getElementById('login-screen').style.display = 'flex';
    document.getElementById('app').style.display = 'none';
    
    if (error.response?.status === 401) {
      document.getElementById('login-error').style.display = 'block';
    } else {
      document.getElementById('login-error').innerText = 'Server Error. Check console.';
      document.getElementById('login-error').style.display = 'block';
    }
  }
};

const bindControls = () => {
  controlsBound = true;
    document.getElementById('btn-force-start').addEventListener('click', async () => {
      try {
        await api.post('/admin/force-start');
        showToast('Game forced to start!', 'success');
      } catch (e) {
        showToast(e.response?.data?.error || 'Failed to force start', 'error');
      }
    });

    document.getElementById('btn-ping').addEventListener('click', async () => {
      try {
        const res = await api.get('/admin/ping');
        showToast(res.data.message || 'Server awake!', 'success');
      } catch (e) {
        showToast('Failed to ping server', 'error');
      }
    });

    document.getElementById('btn-broadcast').addEventListener('click', async (e) => {
      const btn = e.target;
      const msg = document.getElementById('broadcast-msg').value;
      const img = document.getElementById('broadcast-img').value;
      const vid = document.getElementById('broadcast-vid').value;

      const fileInput = document.getElementById('broadcast-file');
      const file = fileInput.files[0];

      if (!msg && !img && !vid && !file) {
        return showToast('Please enter a message, upload a file, or provide a URL.', 'error');
      }

      btn.disabled = true;
      btn.innerText = 'Broadcasting...';
      try {
        let payload, headers = {};
        if (file) {
          payload = new FormData();
          if (msg) payload.append('message', msg);
          if (img) payload.append('imageUrl', img);
          if (vid) payload.append('videoUrl', vid);
          payload.append('file', file);
          headers = { 'Content-Type': 'multipart/form-data' };
        } else {
          payload = { message: msg, imageUrl: img, videoUrl: vid };
        }

        const res = await api.post('/admin/broadcast', payload, { headers });
        showToast(res.data.message, 'success');
        document.getElementById('broadcast-msg').value = '';
        document.getElementById('broadcast-img').value = '';
        document.getElementById('broadcast-vid').value = '';
      } catch (err) {
        showToast(err.response?.data?.error || 'Failed to broadcast', 'error');
      } finally {
        btn.disabled = false;
        btn.innerText = '🚀 Send Broadcast Now';
      }
    });

    document.getElementById('btn-save-settings').addEventListener('click', async () => {
      const val = document.getElementById('input-interval').value;
      const drawVal = document.getElementById('input-draw-interval').value;
      
      const autoMsg = document.getElementById('auto-broadcast-msg').value;
      const autoImg = document.getElementById('auto-broadcast-img').value;
      const autoVid = document.getElementById('auto-broadcast-vid').value;
      const autoTime = document.getElementById('input-auto-time').value;
      const autoFileInput = document.getElementById('auto-broadcast-file');
      const autoFile = autoFileInput.files[0];

      try {
        let payload, headers = {};
        if (autoFile) {
          payload = new FormData();
          payload.append('gameIntervalSec', val);
          payload.append('drawIntervalSec', drawVal);
          if (autoMsg) payload.append('autoAdvertMessage', autoMsg);
          if (autoImg) payload.append('autoAdvertImageUrl', autoImg);
          if (autoVid) payload.append('autoAdvertVideoUrl', autoVid);
          if (autoTime) payload.append('autoAdvertTime', autoTime);
          payload.append('file', autoFile);
          headers = { 'Content-Type': 'multipart/form-data' };
        } else {
          payload = { 
            gameIntervalSec: val,
            drawIntervalSec: drawVal,
            autoAdvertMessage: autoMsg || null,
            autoAdvertImageUrl: autoImg || null,
            autoAdvertVideoUrl: autoVid || null,
            autoAdvertTime: autoTime || null
          };
        }

        const res = await api.post('/admin/settings', payload, { headers });
        showToast(res.data.message || 'Settings saved successfully', 'success');
      } catch (e) {
        showToast('Failed to save settings', 'error');
      }
    });

};

const fetchHistory = async () => {
  try {
    const { data: history } = await api.get('/admin/history');
    const tbody = document.getElementById('history-table-body');
    if (!history || history.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" style="padding: 10px; text-align: center; color: #888;">No games played yet.</td></tr>';
      return;
    }
    
    tbody.innerHTML = history.map(game => `
      <tr style="border-bottom: 1px solid #222;">
        <td style="padding: 10px; font-family: monospace; color: #888;">#${game.id.split('-')[0]}</td>
        <td style="padding: 10px;">${new Date(game.endTime).toLocaleString()}</td>
        <td style="padding: 10px; font-weight: bold; color: #fff;">${game.winningNumber !== null ? game.winningNumber : '-'}</td>
        <td style="padding: 10px; color: #4ade80;">${game.prizePool.toFixed(2)} ETB</td>
        <td style="padding: 10px;">
          ${game.winners.map(w => `<span style="background: #333; padding: 2px 6px; border-radius: 4px; font-size: 0.8rem; margin-right: 4px;">@${w.username || w.firstName}</span>`).join('') || '-'}
        </td>
      </tr>
    `).join('');
  } catch (e) {
    console.error('Failed to fetch history', e);
  }
};

const init = async () => {
  const storedSecret = localStorage.getItem('ADMIN_SECRET');
  if (storedSecret) {
    await attemptLogin(storedSecret);
  }

  document.getElementById('btn-login').addEventListener('click', () => {
    const secret = document.getElementById('input-admin-secret').value;
    if (secret) attemptLogin(secret);
  });
};

const renderStats = (data) => {
  const container = document.getElementById('stats-container');
  container.innerHTML = `
    <h3>Platform Statistics</h3>
    <div class="stat-grid">
      <div class="stat-card">
        <div class="stat-value">${data.totalUsers}</div>
        <div class="stat-label">Total Users</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">${data.totalGames}</div>
        <div class="stat-label">Games Played</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">${data.totalRevenue} ETB</div>
        <div class="stat-label">Total Deposits</div>
      </div>
    </div>
  `;

  if (data.settings?.gameIntervalSec !== undefined) {
    document.getElementById('input-interval').value = data.settings.gameIntervalSec;
  }
  if (data.settings?.drawIntervalSec !== undefined) {
    document.getElementById('input-draw-interval').value = data.settings.drawIntervalSec;
  }
  if (data.settings?.autoAdvertMessage !== undefined) {
    document.getElementById('auto-broadcast-msg').value = data.settings.autoAdvertMessage || '';
  }
  if (data.settings?.autoAdvertImageUrl !== undefined) {
    document.getElementById('auto-broadcast-img').value = data.settings.autoAdvertImageUrl || '';
  }
  if (data.settings?.autoAdvertVideoUrl !== undefined) {
    document.getElementById('auto-broadcast-vid').value = data.settings.autoAdvertVideoUrl || '';
  }
  if (data.settings?.autoAdvertTime !== undefined) {
    document.getElementById('input-auto-time').value = data.settings.autoAdvertTime || '';
  }
};

init();
