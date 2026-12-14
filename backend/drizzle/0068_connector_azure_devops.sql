INSERT INTO `connectors` (`id`, `status`, `config`) VALUES ('azure_devops', 'off', '{"organization":"","auth":"interactive"}') ON CONFLICT DO NOTHING;
