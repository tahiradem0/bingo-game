import api from './api.js';
import { showToast } from './utils.js';

const init = async () => {
  try {
    // Fetch stats (This will automatically grant ADMIN to the first user if there are no admins)
    const { data: stats } = await api.get('/admin/stats');
    
    renderStats(stats);

    // Bind controls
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

  } catch (error) {
    console.error(error);
    if (error.response?.status === 403) {
      document.getElementById('admin-main').innerHTML = `<h2>Forbidden: You are not an admin.</h2>`;
    } else {
      document.getElementById('admin-main').innerHTML = `<h2>Failed to load admin data. Check if server is running.</h2>`;
    }
  }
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
