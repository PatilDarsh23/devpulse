CREATE TABLE IF NOT EXISTS users (
    user_id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    full_name VARCHAR(100) NOT NULL,
    email VARCHAR(150) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    role ENUM('admin', 'developer') NOT NULL DEFAULT 'developer',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS cloud_services (
    service_id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    user_id INT UNSIGNED NOT NULL,
    service_name VARCHAR(100) NOT NULL,
    provider ENUM('AWS', 'GCP', 'Azure', 'Vercel', 'Custom API') NOT NULL,
    endpoint_url VARCHAR(255) NOT NULL,
    monthly_budget DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
    current_spend DECIMAL(10, 2) NOT NULL DEFAULT 0.00,
    status ENUM('healthy', 'degraded', 'down', 'retired') NOT NULL DEFAULT 'healthy',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT fk_services_user
        FOREIGN KEY (user_id) REFERENCES users(user_id)
        ON DELETE CASCADE,
    INDEX idx_user_status (user_id, status)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS health_logs (
    log_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    service_id INT UNSIGNED NOT NULL,
    status_code SMALLINT UNSIGNED NOT NULL,
    latency_ms INT UNSIGNED NOT NULL,
    is_success BOOLEAN NOT NULL DEFAULT TRUE,
    checked_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_logs_service
        FOREIGN KEY (service_id) REFERENCES cloud_services(service_id)
        ON DELETE CASCADE,
    INDEX idx_service_checked (service_id, checked_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS budget_alerts (
    alert_id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    service_id INT UNSIGNED NOT NULL,
    alert_type ENUM('budget_warning', 'budget_exceeded', 'downtime_spike') NOT NULL,
    severity ENUM('low', 'medium', 'critical') NOT NULL DEFAULT 'medium',
    message VARCHAR(255) NOT NULL,
    is_resolved BOOLEAN NOT NULL DEFAULT FALSE,
    triggered_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_alerts_service
        FOREIGN KEY (service_id) REFERENCES cloud_services(service_id)
        ON DELETE CASCADE,
    INDEX idx_unresolved_alerts (is_resolved, severity)
) ENGINE=InnoDB;
