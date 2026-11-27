const express = require('express');
const dns = require('node:dns').promises;
const http = require('node:http');
const https = require('node:https');
const ipaddr = require('ipaddr.js');
const { performance } = require('node:perf_hooks');
const db = require('../config/db');
const verifyToken = require('../middleware/authMiddleware');

const router = express.Router();
const providers = new Set(['AWS', 'GCP', 'Azure', 'Vercel', 'Custom API']);
const statuses = new Set(['healthy', 'degraded', 'down', 'retired']);

function parseId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function parseAmount(value) {
  if (typeof value === 'string' && value.trim() === '') {
    return null;
  }
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 ? amount : null;
}

function isValidEndpoint(value) {
  if (typeof value !== 'string') {
    return false;
  }
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch (error) {
    return false;
  }
}

async function withTransaction(work) {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      console.error('Database transaction rollback failed:', rollbackError);
    }
    throw error;
  } finally {
    connection.release();
  }
}

async function evaluateBudgetAlerts(connection, serviceId, serviceName, spend, budget, previousSpend, previousBudget) {
  const currentRatio = budget > 0 ? Number(spend) / Number(budget) : 0;
  const previousRatio = previousBudget > 0 ? Number(previousSpend) / Number(previousBudget) : 0;

  if (currentRatio >= 1 && previousRatio < 1) {
    await connection.query(
      `INSERT INTO budget_alerts (service_id, alert_type, severity, message)
       VALUES (?, 'budget_exceeded', 'critical', ?)`,
      [serviceId, `${serviceName} exceeded its $${Number(budget).toFixed(2)} monthly cap ($${Number(spend).toFixed(2)}).`]
    );
  } else if (currentRatio >= 0.85 && previousRatio < 0.85) {
    const percentage = Math.round(currentRatio * 100);
    await connection.query(
      `INSERT INTO budget_alerts (service_id, alert_type, severity, message)
       VALUES (?, 'budget_warning', 'medium', ?)`,
      [serviceId, `${serviceName} reached ${percentage}% of its $${Number(budget).toFixed(2)} monthly budget.`]
    );
  }
}

function reportFailure(res, message, error) {
  console.error(`${message}:`, error);
  return res.status(500).json({ error: message });
}

function createProbeError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function isPublicAddress(address) {
  try {
    return ipaddr.process(address).range() === 'unicast';
  } catch (error) {
    return false;
  }
}

async function resolvePublicAddresses(url, timeoutMs) {
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  let addresses;

  if (ipaddr.isValid(hostname)) {
    const parsedAddress = ipaddr.process(hostname);
    addresses = [{
      address: parsedAddress.toString(),
      family: parsedAddress.kind() === 'ipv4' ? 4 : 6
    }];
  } else {
    let timer;
    try {
      addresses = await Promise.race([
        dns.lookup(hostname, { all: true, verbatim: true }),
        new Promise((resolve, reject) => {
          timer = setTimeout(
            () => reject(createProbeError('PROBE_TIMEOUT', 'Probe timed out.')),
            timeoutMs
          );
        })
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  if (!addresses.length || addresses.some(entry => !isPublicAddress(entry.address))) {
    throw createProbeError('PROBE_BLOCKED_ADDRESS', 'Probe targets must resolve to public IP addresses.');
  }
  return addresses;
}

function requestProbe(url, addresses, startedAt, timeoutMs) {
  return new Promise((resolve, reject) => {
    const candidatesFor = (family) => family
      ? addresses.filter(entry => entry.family === family)
      : addresses;
    const lookup = (hostname, options, callback) => {
      if (typeof options === 'function') {
        callback = options;
        options = {};
      }

      const candidates = candidatesFor(options.family);
      if (candidates.length === 0) {
        callback(createProbeError('EAI_ADDRFAMILY', 'No resolved address for the requested family.'));
      } else if (options.all) {
        callback(null, candidates);
      } else {
        callback(null, candidates[0].address, candidates[0].family);
      }
    };
    const transport = url.protocol === 'https:' ? https : http;
    const remainingMs = Math.max(1, timeoutMs - (performance.now() - startedAt));
    const request = transport.request(url, {
      method: 'GET',
      agent: false,
      lookup
    }, (response) => {
      clearTimeout(timer);
      const statusCode = response.statusCode || 503;
      const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
      response.destroy();
      resolve({ statusCode, latencyMs });
    });
    const timer = setTimeout(
      () => request.destroy(createProbeError('PROBE_TIMEOUT', 'Probe timed out.')),
      remainingMs
    );

    request.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    request.end();
  });
}

router.get('/dashboard/summary', verifyToken, async (req, res) => {
  try {
    const userId = req.user.user_id;
    const [[kpi]] = await db.query(
      `SELECT COUNT(*) AS total_services,
              COALESCE(SUM(monthly_budget), 0) AS total_budget,
              COALESCE(SUM(current_spend), 0) AS total_spend,
              COALESCE(SUM(status = 'healthy'), 0) AS healthy_count,
              COALESCE(SUM(status IN ('degraded', 'down')), 0) AS impaired_count
       FROM cloud_services
       WHERE user_id = ? AND status != 'retired'`,
      [userId]
    );
    const [[latency]] = await db.query(
      `SELECT COALESCE(ROUND(AVG(hl.latency_ms), 1), 0) AS avg_latency_ms
       FROM health_logs hl
       INNER JOIN cloud_services cs ON hl.service_id = cs.service_id
       WHERE cs.user_id = ?`,
      [userId]
    );
    const [alerts] = await db.query(
      `SELECT ba.*, cs.service_name, cs.provider
       FROM budget_alerts ba
       INNER JOIN cloud_services cs ON ba.service_id = cs.service_id
       WHERE cs.user_id = ? AND ba.is_resolved = FALSE
       ORDER BY FIELD(ba.severity, 'critical', 'medium', 'low'), ba.triggered_at DESC`,
      [userId]
    );

    return res.json({
      kpis: {
        total_services: Number(kpi.total_services),
        total_budget: Number(kpi.total_budget),
        total_spend: Number(kpi.total_spend),
        healthy_count: Number(kpi.healthy_count),
        impaired_count: Number(kpi.impaired_count),
        avg_latency_ms: Number(latency.avg_latency_ms),
        open_alerts_count: alerts.length
      },
      alerts
    });
  } catch (error) {
    return reportFailure(res, 'Failed to load dashboard summary.', error);
  }
});

router.get('/', verifyToken, async (req, res) => {
  try {
    const { provider, status } = req.query;
    if (provider && !providers.has(provider)) {
      return res.status(400).json({ error: 'Invalid provider filter.' });
    }
    if (status && !statuses.has(status)) {
      return res.status(400).json({ error: 'Invalid status filter.' });
    }

    let sql = `
      SELECT cs.*,
             COALESCE(hl.avg_latency_ms, 0) AS avg_latency_ms,
             COALESCE(ba.open_alerts, 0) AS open_alerts
      FROM cloud_services cs
      LEFT JOIN (
        SELECT service_id, ROUND(AVG(latency_ms), 1) AS avg_latency_ms
        FROM health_logs
        GROUP BY service_id
      ) hl ON hl.service_id = cs.service_id
      LEFT JOIN (
        SELECT service_id, COUNT(*) AS open_alerts
        FROM budget_alerts
        WHERE is_resolved = FALSE
        GROUP BY service_id
      ) ba ON ba.service_id = cs.service_id
      WHERE cs.user_id = ?`;
    const params = [req.user.user_id];

    if (provider) {
      sql += ' AND cs.provider = ?';
      params.push(provider);
    }
    if (status) {
      sql += ' AND cs.status = ?';
      params.push(status);
    }

    sql += ' ORDER BY cs.created_at DESC';
    const [services] = await db.query(sql, params);
    return res.json(services);
  } catch (error) {
    return reportFailure(res, 'Failed to fetch services.', error);
  }
});

router.post('/', verifyToken, async (req, res) => {
  try {
    const body = req.body || {};
    const serviceName = typeof body.service_name === 'string' ? body.service_name.trim() : '';
    const provider = body.provider;
    const endpointUrl = body.endpoint_url;
    const budget = body.monthly_budget === undefined ? 0 : parseAmount(body.monthly_budget);
    const spend = body.current_spend === undefined ? 0 : parseAmount(body.current_spend);
    const status = body.status === undefined ? 'healthy' : body.status;

    if (!serviceName || serviceName.length > 100 || !providers.has(provider) || !isValidEndpoint(endpointUrl)) {
      return res.status(400).json({ error: 'Provide a service name, supported provider, and valid HTTP(S) endpoint URL.' });
    }
    if (budget === null || spend === null || !statuses.has(status)) {
      return res.status(400).json({ error: 'Budget, spend, or status is invalid.' });
    }

    const result = await withTransaction(async (connection) => {
      const [insert] = await connection.query(
        `INSERT INTO cloud_services
         (user_id, service_name, provider, endpoint_url, monthly_budget, current_spend, status)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [req.user.user_id, serviceName, provider, endpointUrl, budget, spend, status]
      );
      await evaluateBudgetAlerts(connection, insert.insertId, serviceName, spend, budget, 0, budget);
      return insert.insertId;
    });

    return res.status(201).json({
      message: 'Cloud service registered',
      service_id: result
    });
  } catch (error) {
    return reportFailure(res, 'Failed to create service.', error);
  }
});

router.put('/:id', verifyToken, async (req, res) => {
  try {
    const serviceId = parseId(req.params.id);
    if (!serviceId) {
      return res.status(400).json({ error: 'Invalid service ID.' });
    }

    const body = req.body || {};
    const result = await withTransaction(async (connection) => {
      const [rows] = await connection.query(
        'SELECT * FROM cloud_services WHERE service_id = ? AND user_id = ?',
        [serviceId, req.user.user_id]
      );
      if (rows.length === 0) {
        return null;
      }

      const current = rows[0];
      const name = body.service_name === undefined ? current.service_name :
        (typeof body.service_name === 'string' ? body.service_name.trim() : '');
      const provider = body.provider === undefined ? current.provider : body.provider;
      const endpointUrl = body.endpoint_url === undefined ? current.endpoint_url : body.endpoint_url;
      const budget = body.monthly_budget === undefined ? Number(current.monthly_budget) : parseAmount(body.monthly_budget);
      const spend = body.current_spend === undefined ? Number(current.current_spend) : parseAmount(body.current_spend);
      const status = body.status === undefined ? current.status : body.status;

      if (!name || name.length > 100 || !providers.has(provider) || !isValidEndpoint(endpointUrl)) {
        return { invalid: 'Service details are invalid.' };
      }
      if (budget === null || spend === null || !statuses.has(status)) {
        return { invalid: 'Budget, spend, or status is invalid.' };
      }

      await connection.query(
        `UPDATE cloud_services
         SET service_name = ?, provider = ?, endpoint_url = ?, monthly_budget = ?, current_spend = ?, status = ?
         WHERE service_id = ? AND user_id = ?`,
        [name, provider, endpointUrl, budget, spend, status, serviceId, req.user.user_id]
      );
      await evaluateBudgetAlerts(
        connection,
        serviceId,
        name,
        spend,
        budget,
        Number(current.current_spend),
        Number(current.monthly_budget)
      );
      return { updated: true };
    });

    if (result === null) {
      return res.status(404).json({ error: 'Service not found.' });
    }
    if (result.invalid) {
      return res.status(400).json({ error: result.invalid });
    }
    return res.json({ message: 'Service updated successfully' });
  } catch (error) {
    return reportFailure(res, 'Failed to update service.', error);
  }
});

router.delete('/:id', verifyToken, async (req, res) => {
  try {
    const serviceId = parseId(req.params.id);
    if (!serviceId) {
      return res.status(400).json({ error: 'Invalid service ID.' });
    }
    const [result] = await db.query(
      'DELETE FROM cloud_services WHERE service_id = ? AND user_id = ?',
      [serviceId, req.user.user_id]
    );
    if (result.affectedRows === 0) {
      return res.status(404).json({ error: 'Service not found.' });
    }
    return res.json({ message: 'Service deleted successfully' });
  } catch (error) {
    return reportFailure(res, 'Failed to delete service.', error);
  }
});

router.post('/:id/logs', verifyToken, async (req, res) => {
  try {
    const serviceId = parseId(req.params.id);
    const body = req.body || {};
    const statusCode = Number(body.status_code);
    const latency = Number(body.latency_ms);
    if (!serviceId || !Number.isInteger(statusCode) || statusCode < 100 || statusCode > 599 ||
        !Number.isSafeInteger(latency) || latency < 0) {
      return res.status(400).json({ error: 'Valid service ID, HTTP status code, and non-negative latency are required.' });
    }

    const result = await withTransaction(async (connection) => {
      const [rows] = await connection.query(
        'SELECT service_id, service_name, status FROM cloud_services WHERE service_id = ? AND user_id = ?',
        [serviceId, req.user.user_id]
      );
      if (rows.length === 0) {
        return null;
      }

      const service = rows[0];
      const isSuccess = statusCode >= 200 && statusCode < 400;
      const newStatus = !isSuccess ? 'down' : (latency > 1000 ? 'degraded' : 'healthy');
      await connection.query(
        'INSERT INTO health_logs (service_id, status_code, latency_ms, is_success) VALUES (?, ?, ?, ?)',
        [serviceId, statusCode, latency, isSuccess]
      );

      if (newStatus === 'down') {
        await connection.query(
          `INSERT INTO budget_alerts (service_id, alert_type, severity, message)
           VALUES (?, 'downtime_spike', 'critical', ?)`,
          [serviceId, `${service.service_name} returned HTTP ${statusCode} (${latency}ms).`]
        );
      } else if (newStatus === 'degraded') {
        await connection.query(
          `INSERT INTO budget_alerts (service_id, alert_type, severity, message)
           VALUES (?, 'downtime_spike', 'medium', ?)`,
          [serviceId, `High latency spike (${latency}ms) detected on ${service.service_name}.`]
        );
      }

      await connection.query(
        'UPDATE cloud_services SET status = ? WHERE service_id = ? AND user_id = ?',
        [newStatus, serviceId, req.user.user_id]
      );
      return newStatus;
    });

    if (result === null) {
      return res.status(404).json({ error: 'Service not found.' });
    }
    return res.status(201).json({
      message: 'Health log recorded',
      computed_status: result
    });
  } catch (error) {
    return reportFailure(res, 'Failed to record health log.', error);
  }
});

router.get('/:id/logs', verifyToken, async (req, res) => {
  try {
    const serviceId = parseId(req.params.id);
    if (!serviceId) {
      return res.status(400).json({ error: 'Invalid service ID.' });
    }
    const [logs] = await db.query(
      `SELECT hl.*
       FROM health_logs hl
       INNER JOIN cloud_services cs ON hl.service_id = cs.service_id
       WHERE hl.service_id = ? AND cs.user_id = ?
       ORDER BY hl.checked_at DESC
       LIMIT 25`,
      [serviceId, req.user.user_id]
    );
    return res.json(logs);
  } catch (error) {
    return reportFailure(res, 'Failed to load logs.', error);
  }
});

router.patch('/alerts/:alertId/resolve', verifyToken, async (req, res) => {
  try {
    const alertId = parseId(req.params.alertId);
    if (!alertId) {
      return res.status(400).json({ error: 'Invalid alert ID.' });
    }

    const [alerts] = await db.query(
      `SELECT ba.is_resolved
       FROM budget_alerts ba
       INNER JOIN cloud_services cs ON ba.service_id = cs.service_id
       WHERE ba.alert_id = ? AND cs.user_id = ?`,
      [alertId, req.user.user_id]
    );
    if (alerts.length === 0) {
      return res.status(404).json({ error: 'Alert not found.' });
    }
    if (!alerts[0].is_resolved) {
      await db.query('UPDATE budget_alerts SET is_resolved = TRUE WHERE alert_id = ?', [alertId]);
    }
    return res.json({ message: 'Alert marked as resolved' });
  } catch (error) {
    return reportFailure(res, 'Failed to resolve alert.', error);
  }
});

router.post('/:id/probe', verifyToken, async (req, res) => {
  const serviceId = parseId(req.params.id);
  if (!serviceId) {
    return res.status(400).json({ error: 'Invalid service ID.' });
  }

  try {
    const [services] = await db.query(
      'SELECT service_id, service_name, endpoint_url FROM cloud_services WHERE service_id = ? AND user_id = ?',
      [serviceId, req.user.user_id]
    );
    if (services.length === 0) {
      return res.status(404).json({ error: 'Service not found.' });
    }

    const service = services[0];
    let url;
    try {
      url = new URL(service.endpoint_url);
    } catch (error) {
      return res.status(400).json({ error: 'The service endpoint URL is invalid.' });
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      return res.status(400).json({ error: 'Probe endpoints must be HTTP(S) URLs without embedded credentials.' });
    }

    const timeoutMs = 8000;
    const startedAt = performance.now();
    let probeResult;
    try {
      const addresses = await resolvePublicAddresses(url, timeoutMs);
      probeResult = await requestProbe(url, addresses, startedAt, timeoutMs);
    } catch (error) {
      if (error.code === 'PROBE_BLOCKED_ADDRESS') {
        return res.status(400).json({ error: 'Probe targets must resolve only to public IP addresses.' });
      }
      probeResult = {
        statusCode: error.code === 'PROBE_TIMEOUT' ? 504 : 503,
        latencyMs: Math.max(1, Math.round(performance.now() - startedAt))
      };
    }

    const isSuccess = probeResult.statusCode >= 200 && probeResult.statusCode < 300;
    const newStatus = !isSuccess
      ? 'down'
      : (probeResult.latencyMs > 1000 ? 'degraded' : 'healthy');
    const recordResult = await withTransaction(async (connection) => {
      const [currentServices] = await connection.query(
        'SELECT endpoint_url FROM cloud_services WHERE service_id = ? AND user_id = ? FOR UPDATE',
        [serviceId, req.user.user_id]
      );
      if (currentServices.length === 0) {
        return 'missing';
      }
      if (currentServices[0].endpoint_url !== service.endpoint_url) {
        return 'changed';
      }

      await connection.query(
        'INSERT INTO health_logs (service_id, status_code, latency_ms, is_success) VALUES (?, ?, ?, ?)',
        [serviceId, probeResult.statusCode, probeResult.latencyMs, isSuccess]
      );
      if (newStatus === 'down') {
        await connection.query(
          `INSERT INTO budget_alerts (service_id, alert_type, severity, message)
           VALUES (?, 'downtime_spike', 'critical', ?)`,
          [serviceId, `Live probe failed on ${service.service_name}: HTTP ${probeResult.statusCode} (${probeResult.latencyMs}ms).`]
        );
      } else if (newStatus === 'degraded') {
        await connection.query(
          `INSERT INTO budget_alerts (service_id, alert_type, severity, message)
           VALUES (?, 'downtime_spike', 'medium', ?)`,
          [serviceId, `Live probe slow on ${service.service_name}: ${probeResult.latencyMs}ms response time.`]
        );
      }
      await connection.query(
        'UPDATE cloud_services SET status = ? WHERE service_id = ? AND user_id = ?',
        [newStatus, serviceId, req.user.user_id]
      );
      return 'recorded';
    });

    if (recordResult === 'missing') {
      return res.status(404).json({ error: 'Service not found.' });
    }
    if (recordResult === 'changed') {
      return res.status(409).json({ error: 'Service endpoint changed during the probe. Please try again.' });
    }
    return res.status(201).json({
      message: 'Live probe completed',
      status_code: probeResult.statusCode,
      latency_ms: probeResult.latencyMs,
      computed_status: newStatus
    });
  } catch (error) {
    return reportFailure(res, 'Live probe failed.', error);
  }
});

module.exports = router;
