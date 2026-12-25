import { NextRequest, NextResponse } from 'next/server';
import { runDailyBriefing } from '@/lib/cron-jobs/dailyBriefing';
import { verifyCronSecret } from '@/lib/supabase-server';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
    if (!verifyCronSecret(req)) {
        console.warn('❌ Cron Authorization Failed');
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    try {
        console.log('🌅 Starting Daily Briefing Cron Job via route');
        const result = await runDailyBriefing();
        return NextResponse.json(result);
    } catch (error: any) {
        console.error('Daily Briefing Cron Failed:', error);
        return NextResponse.json({ error: error.message }, { status: 500 });
    }
}

