INSERT INTO `connectors` (`id`, `status`, `config`) VALUES ('gmail', 'off', '{"client_id":""}') ON CONFLICT DO NOTHING;
