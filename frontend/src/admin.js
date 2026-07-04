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

    document.getElementById('btn-save-settings').addEventListener('click', async () => {
      const val = document.getElementById('input-interval').value;
      const drawVal = document.getElementById('input-draw-interval').value;
      try {
        await api.post('/admin/settings', { 
          gameIntervalSec: val,
          drawIntervalSec: drawVal
        });
        showToast('Settings saved successfully', 'success');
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
};

init();
