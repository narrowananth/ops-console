INSERT INTO `connectors` (`id`, `status`, `config`) VALUES ('aws', 'off', '{"profile":"","server_region":"","region":"","allow_writes":true}') ON CONFLICT DO NOTHING;
