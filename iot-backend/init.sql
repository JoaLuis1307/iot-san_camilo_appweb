-- SQL script to initialize the database
CREATE TABLE IF NOT EXISTS sensor_data (
    id SERIAL PRIMARY KEY,
    device_id VARCHAR(50) NOT NULL,
    type VARCHAR(50) NOT NULL, -- e.g., 'temperature', 'humidity', 'level'
    value FLOAT NOT NULL,
    unit VARCHAR(10), -- e.g., 'C', '%', 'cm'
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Optional: Create an index for faster queries by device_id
CREATE INDEX IF NOT EXISTS idx_device_id ON sensor_data(device_id);

-- New table for Map Points
CREATE TABLE IF NOT EXISTS map_points (
    id SERIAL PRIMARY KEY,
    name VARCHAR(100),
    latitude DOUBLE PRECISION NOT NULL,
    longitude DOUBLE PRECISION NOT NULL,
    type VARCHAR(50) DEFAULT 'marker', -- e.g., 'gateway', 'bin', 'node'
    description TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
