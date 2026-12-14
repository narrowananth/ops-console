INSERT INTO `connectors` (`id`, `status`, `config`) VALUES ('vercel', 'off', '{}'), ('cloudflare', 'off', '{}'), ('stripe', 'off', '{}') ON CONFLICT DO NOTHING;
