INSERT INTO `connectors` (`id`, `status`, `config`) VALUES ('jenkins', 'off', '{"url":"","username":""}') ON CONFLICT DO NOTHING;
