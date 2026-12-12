INSERT INTO `connectors` (`id`, `status`, `config`) VALUES ('aws', 'off', '{"profile":"","server_region":"","region":"","allow_writes":false}') ON CONFLICT DO NOTHING;
