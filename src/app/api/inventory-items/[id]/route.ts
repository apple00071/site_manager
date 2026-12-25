import { NextRequest, NextResponse } from 'next/server';
import { getAuthUser, supabaseAdmin } from '@/lib/supabase-server';
import { verifyProjectBranchAccess } from '@/lib/branch-helper';
import { verifyPermission } from '@/lib/rbac';
import { PERMISSION_NODES } from '@/lib/rbac-constants';

// Force dynamic rendering
export const dynamic = 'force-dynamic';

// DELETE - Delete inventory item by ID
export async function DELETE(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const { id } = await params;

        const { user, error: authError } = await getAuthUser();
        if (authError || !user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const userId = user.id;
        const userRole = (user.user_metadata?.role || user.app_metadata?.role || 'employee') as string;

        if (!id) {
            return NextResponse.json({ error: 'id is required' }, { status: 400 });
        }

        // Check if user owns this item or is admin
        const { data: existingItem, error: fetchError } = await supabaseAdmin
            .from('inventory_items')
            .select('created_by, project_id')
            .eq('id', id)
            .single();

        if (fetchError || !existingItem) {
            return NextResponse.json({ error: 'Item not found' }, { status: 404 });
        }

        const branchAccess = await verifyProjectBranchAccess(user, existingItem.project_id);
        if (!branchAccess.allowed) {
            return NextResponse.json({ error: branchAccess.error }, { status: branchAccess.status });
        }

        const isAdmin = user.isAdmin;
        const permCheck = await verifyPermission(user, PERMISSION_NODES.INVENTORY_DELETE);

        // Only allow deletion if user is an admin or has explicit permission
        if (!isAdmin && !permCheck.allowed) {
            return NextResponse.json({ error: 'Forbidden: You do not have permission to delete expenses' }, { status: 403 });
        }

        const { error } = await supabaseAdmin
            .from('inventory_items')
            .delete()
            .eq('id', id);

        if (error) {
            console.error('Error deleting inventory item:', error);
            return NextResponse.json({ error: 'Failed to delete inventory item' }, { status: 500 });
        }

        return NextResponse.json({ success: true });
    } catch (error) {
        console.error('Unexpected error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}

// PATCH - Update inventory item by ID
export async function PATCH(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const { id } = await params;

        const { user, error: authError } = await getAuthUser();
        if (authError || !user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const userId = user.id;
        const userRole = (user.user_metadata?.role || user.app_metadata?.role || 'employee') as string;

        if (!id) {
            return NextResponse.json({ error: 'id is required' }, { status: 400 });
        }

        const body = await request.json();

        // Check if user owns this item or is admin
        const { data: existingItem, error: fetchError } = await supabaseAdmin
            .from('inventory_items')
            .select('created_by, project_id')
            .eq('id', id)
            .single();

        if (fetchError || !existingItem) {
            return NextResponse.json({ error: 'Item not found' }, { status: 404 });
        }

        const branchAccess = await verifyProjectBranchAccess(user, existingItem.project_id);
        if (!branchAccess.allowed) {
            return NextResponse.json({ error: branchAccess.error }, { status: branchAccess.status });
        }

        const isAdmin = user.isAdmin;
        const permCheck = await verifyPermission(user, PERMISSION_NODES.INVENTORY_EDIT);

        // Only allow update if user is the creator or is an admin/has permission
        if (existingItem.created_by !== userId && !isAdmin && !permCheck.allowed) {
            return NextResponse.json({ error: 'Forbidden: You can only edit your own items' }, { status: 403 });
        }

        // Whitelist valid DB columns (strips non-DB flags like is_expense)
        const ALLOWED_COLUMNS = [
            'item_name',
            'quantity',
            'supplier_name',
            'date_purchased',
            'bill_urls',
            'total_cost',
            'po_id',
            'expense_type',
        ];
        const updates: Record<string, any> = {};
        for (const key of ALLOWED_COLUMNS) {
            if (body[key] !== undefined) {
                updates[key] = body[key];
            }
        }
        if (body.bill_url && (!updates.bill_urls || updates.bill_urls.length === 0)) {
            updates.bill_urls = [body.bill_url];
        }

        if (updates.quantity !== undefined && (typeof updates.quantity !== 'number' || !Number.isFinite(updates.quantity) || updates.quantity < 0)) {
            return NextResponse.json({ error: 'quantity must be a non-negative number' }, { status: 400 });
        }
        if (updates.total_cost !== undefined && (typeof updates.total_cost !== 'number' || !Number.isFinite(updates.total_cost) || updates.total_cost < 0)) {
            return NextResponse.json({ error: 'total_cost must be a non-negative number' }, { status: 400 });
        }

        if (Object.keys(updates).length === 0) {
            return NextResponse.json({ error: 'No valid fields provided to update' }, { status: 400 });
        }

        const { data: item, error } = await supabaseAdmin
            .from('inventory_items')
            .update(updates)
            .eq('id', id)
            .select(`
        *,
        created_by_user:users!inventory_items_created_by_fkey(id, full_name, email)
      `)
            .single();

        if (error) {
            console.error('Error updating inventory item:', error);
            return NextResponse.json({ error: 'Failed to update inventory item' }, { status: 500 });
        }

        return NextResponse.json({ item });
    } catch (error) {
        console.error('Unexpected error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
