export const config = Object.freeze({
    server: {
        // 127.0.0.1 allows this computer only (the desk routes the Pico uses need no login).
        // Set HOST=0.0.0.0 in .env to let the Pico W connect over Wi-Fi.
        host: process.env.HOST ?? '127.0.0.1',
        port: Number(process.env.PORT ?? 3000),
    },

    client: {
        url: process.env.WEB_CLIENT_URL,
    },

    supaBase: {
        url: process.env.SUPABASE_URL,
        publishableKey: process.env.SUPABASE_PUBLISHABLE_KEY,
        serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
    },
    env: {
        isProduction: process.env.PRODUCTION === 'true', // the string "false" would otherwise count as true
    }
});