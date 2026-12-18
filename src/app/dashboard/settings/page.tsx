'use client';

import { useState, useEffect } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import { supabase } from '@/lib/supabase';
import LeaveSection from '@/components/leaves/LeaveSection';
import PayrollSection from '@/components/payroll/PayrollSection';
import EmployeeAttendanceTab from '@/components/attendance/EmployeeAttendanceTab';
import { useUserPermissions } from '@/hooks/useUserPermissions';

const profileSchema = z.object({
  full_name: z.string().min(1, 'Full name is required'),
  email: z.string().email('Invalid email address').min(1, 'Email is required'),
  phone_number: z.string().min(10, 'Phone number must be at least 10 digits').optional().or(z.literal('')),
  dob: z.string().optional().or(z.literal('')),
  blood_group: z.string().optional().or(z.literal('')),
  emergency_contact_number: z.string().optional().or(z.literal('')),
  address: z.string().optional().or(z.literal('')),
  current_password: z.string().optional(),
  new_password: z.string().min(6, 'Password must be at least 6 characters').optional().or(z.literal('')),
  confirm_password: z.string().optional(),
}).refine(data => {
  if (data.new_password && !data.current_password) {
    return false;
  }
  return true;
}, {
  message: "Current password is required to set a new password",
  path: ["current_password"],
}).refine(data => {
  if (data.new_password && data.new_password !== data.confirm_password) {
    return false;
  }
  return true;
}, {
  message: "Passwords don't match",
  path: ["confirm_password"],
});

type ProfileFormValues = z.infer<typeof profileSchema>;

export default function SettingsPage() {
  const { user, updateUserEmail, isAdmin } = useAuth();
  const { hasPermission } = useUserPermissions();
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<{ type: 'success' | 'error', text: string } | null>(null);
  const [userProfile, setUserProfile] = useState<any>(null);
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [activeTab, setActiveTab] = useState<'profile' | 'leaves' | 'payroll' | 'attendance'>('profile');

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<ProfileFormValues>({
    resolver: zodResolver(profileSchema),
    defaultValues: {
      full_name: '',
      email: '',
      phone_number: '',
      dob: '',
      blood_group: '',
      emergency_contact_number: '',
      address: '',
      current_password: '',
      new_password: '',
      confirm_password: '',
    },
  });

  useEffect(() => {
    if (!user) {
      router.push('/login');
      return;
    }

    const fetchUserProfile = async () => {
      try {
        const { data, error } = await supabase
          .from('users')
          .select('*')
          .eq('id', user.id)
          .single();

        if (error) {
          // If user record doesn't exist yet, try to create it via API
          if (error.code === 'PGRST116' || error.code === '42501') {
            console.log('User record not found in users table, creating via API...');
            try {
              const response = await fetch('/api/admin/users', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  email: user.email || '',
                  full_name: user.user_metadata?.full_name || user.email?.split('@')[0] || 'User',
                  role: user.user_metadata?.role || 'employee',
                  password: 'temp123456' // Temporary password, should be reset
                })
              });

              if (response.ok) {
                // Fetch the created user
                const { data: newUser, error: fetchError } = await supabase
                  .from('users')
                  .select('*')
                  .eq('id', user.id)
                  .single();

                if (!fetchError && newUser) {
                  setUserProfile(newUser);
                  reset({
                    full_name: newUser.full_name || '',
                    email: user.email || '',
                    phone_number: newUser.phone_number || '',
                    dob: newUser.dob || user.user_metadata?.dob || '',
                    blood_group: newUser.blood_group || user.user_metadata?.blood_group || '',
                    emergency_contact_number: newUser.emergency_contact_number || user.user_metadata?.emergency_contact_number || '',
                    address: newUser.address || user.user_metadata?.address || '',
                  });
                  return;
                }
              }
            } catch (apiError) {
              console.error('Error creating user via API:', apiError);
            }
          }
          // If still can't create, use auth user data
          setUserProfile({
            id: user.id,
            email: user.email || '',
            full_name: user.user_metadata?.full_name || user.email?.split('@')[0] || 'User',
            role: user.user_metadata?.role || 'employee'
          } as any);
          reset({
            full_name: user.user_metadata?.full_name || '',
            email: user.email || '',
            phone_number: user.user_metadata?.phone_number || '',
            dob: user.user_metadata?.dob || '',
            blood_group: user.user_metadata?.blood_group || '',
            emergency_contact_number: user.user_metadata?.emergency_contact_number || '',
            address: user.user_metadata?.address || '',
          });
          return;
        }

        setUserProfile(data);
        reset({
          full_name: data.full_name || '',
          email: user.email || '',
          phone_number: data.phone_number || '',
          dob: data.dob || user.user_metadata?.dob || '',
          blood_group: data.blood_group || user.user_metadata?.blood_group || '',
          emergency_contact_number: data.emergency_contact_number || user.user_metadata?.emergency_contact_number || '',
          address: data.address || user.user_metadata?.address || '',
        });
      } catch (error) {
        console.error('Error fetching user profile:', error);
      }
    };

    fetchUserProfile();
  }, [user, router, reset]);

  const onSubmit = async (data: ProfileFormValues) => {
    setLoading(true);
    setMessage(null);

    try {
      // Update profile information in database
      const updatePayload: any = {
        full_name: data.full_name,
        phone_number: data.phone_number || null,
        dob: data.dob || null,
        blood_group: data.blood_group || null,
        emergency_contact_number: data.emergency_contact_number || null,
        address: data.address || null,
        updated_at: new Date().toISOString(),
      };

      const { error: profileError } = await supabase
        .from('users')
        .update(updatePayload)
        .eq('id', user?.id);

      if (profileError) {
        // Fallback if specific columns are missing in public.users
        if (profileError.code === '42703') {
          delete updatePayload.dob;
          delete updatePayload.blood_group;
          delete updatePayload.emergency_contact_number;
          delete updatePayload.address;
          const retry = await supabase
            .from('users')
            .update(updatePayload)
            .eq('id', user?.id);
          if (retry.error) throw retry.error;
        } else {
          throw profileError;
        }
      }

      // Sync user_metadata in Supabase Auth
      try {
        await supabase.auth.updateUser({
          data: {
            full_name: data.full_name,
            phone_number: data.phone_number || null,
            dob: data.dob || null,
            blood_group: data.blood_group || null,
            emergency_contact_number: data.emergency_contact_number || null,
            address: data.address || null,
          }
        });
      } catch (metaErr) {
        console.warn('Could not sync user_metadata:', metaErr);
      }

      // Update email if changed
      if (data.email !== user?.email) {
        await updateUserEmail(data.email);
      }

      // Update password if provided
      if (data.current_password && data.new_password) {
        const response = await fetch('/api/auth/change-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ new_password: data.new_password }),
        });

        if (!response.ok) {
          const payload = await response.json().catch(() => ({}));
          throw new Error(payload.error || 'Failed to update password');
        }
      }

      setMessage({
        type: 'success',
        text: 'Profile updated successfully',
      });

      // Redirect back to dashboard after successful update
      router.push('/dashboard');
    } catch (error: any) {
      setMessage({
        type: 'error',
        text: error.message || 'An error occurred while updating your profile',
      });
    } finally {
      setLoading(false);
    }
  };

  if (!user || !userProfile) {
    return (
      <div className="flex justify-center items-center min-h-screen">
        <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-gray-900"></div>
      </div>
    );
  }

  return (
    <div className="py-10">
      <header className="lg:hidden">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <h1 className="text-3xl font-bold leading-tight text-gray-900">Settings</h1>
        </div>
      </header>
      <main>
        <div className="max-w-7xl mx-auto sm:px-6 lg:px-8">
          <div className="px-4 py-8 sm:px-0 space-y-6">

            {/* Nav Tabs */}
            {!isAdmin && (
              <div className="flex gap-4 border-b border-gray-200 mb-6 overflow-x-auto no-scrollbar scroll-smooth">
                <button
                  onClick={() => setActiveTab('profile')}
                  className={`pb-4 text-sm font-bold transition-all border-b-2 flex-shrink-0 whitespace-nowrap ${activeTab === 'profile'
                    ? 'border-yellow-500 text-yellow-600'
                    : 'border-transparent text-gray-500 hover:text-gray-700'
                    }`}
                >
                  Profile Information
                </button>
                <button
                  onClick={() => setActiveTab('leaves')}
                  className={`pb-4 text-sm font-bold transition-all border-b-2 flex-shrink-0 whitespace-nowrap ${activeTab === 'leaves'
                    ? 'border-yellow-500 text-yellow-600'
                    : 'border-transparent text-gray-500 hover:text-gray-700'
                    }`}
                >
                  Leave Requests
                </button>
                <button
                  onClick={() => setActiveTab('payroll')}
                  className={`pb-4 text-sm font-bold transition-all border-b-2 flex-shrink-0 whitespace-nowrap ${activeTab === 'payroll'
                    ? 'border-yellow-500 text-yellow-600'
                    : 'border-transparent text-gray-500 hover:text-gray-700'
                    }`}
                >
                  My Payroll
                </button>
                <button
                  onClick={() => setActiveTab('attendance')}
                  className={`pb-4 text-sm font-bold transition-all border-b-2 flex-shrink-0 whitespace-nowrap ${activeTab === 'attendance'
                    ? 'border-yellow-500 text-yellow-600'
                    : 'border-transparent text-gray-500 hover:text-gray-700'
                    }`}
                >
                  My Attendance
                </button>
              </div>
            )}

            {activeTab === 'profile' && (
              <div className="bg-white shadow overflow-hidden sm:rounded-lg">
                <div className="px-4 py-5 sm:px-6">
                  <h3 className="text-lg leading-6 font-medium text-gray-900">Profile Information</h3>
                  <p className="mt-1 max-w-2xl text-sm text-gray-500">Update your account settings</p>
                </div>

                {message && (
                  <div className={`px-4 py-3 ${message.type === 'success' ? 'bg-green-50' : 'bg-red-50'}`}>
                    <p className={`text-sm ${message.type === 'success' ? 'text-green-800' : 'text-red-800'}`}>
                      {message.text}
                    </p>
                  </div>
                )}

                <div className="border-t border-gray-200 px-4 py-5 sm:p-6">
                  <form onSubmit={handleSubmit(onSubmit)} className="space-y-6">
                    <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
                      <div className="sm:col-span-2">
                        <label htmlFor="full_name" className="block text-sm font-medium text-gray-700 mb-1">
                          Full Name
                        </label>
                        <input
                          id="full_name"
                          type="text"
                          {...register('full_name')}
                          className="block w-full px-3 py-2 border border-gray-300 rounded-lg text-sm bg-white shadow-sm focus:outline-none focus:ring-2 focus:ring-yellow-500 focus:border-yellow-500"
                        />
                        {errors.full_name && (
                          <p className="mt-1 text-sm text-red-600">{errors.full_name.message}</p>
                        )}
                      </div>

                      <div>
                        <label htmlFor="email" className="block text-sm font-medium text-gray-700 mb-1">
                          Email
                        </label>
                        <input
                          id="email"
                          type="email"
                          {...register('email')}
                          className="block w-full px-3 py-2 border border-gray-300 rounded-lg text-sm bg-white shadow-sm focus:outline-none focus:ring-2 focus:ring-yellow-500 focus:border-yellow-500"
                        />
                        {errors.email && (
                          <p className="mt-1 text-sm text-red-600">{errors.email.message}</p>
                        )}
                      </div>

                      <div>
                        <label htmlFor="phone_number" className="block text-sm font-medium text-gray-700 mb-1">
                          Phone Number
                        </label>
                        <input
                          id="phone_number"
                          type="tel"
                          {...register('phone_number')}
                          placeholder="10-digit mobile number"
                          className="block w-full px-3 py-2 border border-gray-300 rounded-lg text-sm bg-white shadow-sm focus:outline-none focus:ring-2 focus:ring-yellow-500 focus:border-yellow-500"
                        />
                        {errors.phone_number && (
                          <p className="mt-1 text-sm text-red-600">{errors.phone_number.message}</p>
                        )}
                      </div>
                    </div>

                    <div className="border-t border-gray-100 pt-5">
                      <h4 className="text-sm font-semibold text-gray-900 mb-4">Personal &amp; Emergency Details</h4>
                      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
                        <div>
                          <label htmlFor="dob" className="block text-sm font-medium text-gray-700 mb-1">
                            Date of Birth (DOB)
                          </label>
                          <input
                            id="dob"
                            type="date"
                            {...register('dob')}
                            className="block w-full px-3 py-2 border border-gray-300 rounded-lg text-sm bg-white shadow-sm focus:outline-none focus:ring-2 focus:ring-yellow-500 focus:border-yellow-500"
                          />
                          {errors.dob && (
                            <p className="mt-1 text-sm text-red-600">{errors.dob.message}</p>
                          )}
                        </div>

                        <div>
                          <label htmlFor="blood_group" className="block text-sm font-medium text-gray-700 mb-1">
                            Blood Group
                          </label>
                          <select
                            id="blood_group"
                            {...register('blood_group')}
                            className="block w-full px-3 py-2 border border-gray-300 rounded-lg text-sm bg-white shadow-sm focus:outline-none focus:ring-2 focus:ring-yellow-500 focus:border-yellow-500"
                          >
                            <option value="">Select Blood Group</option>
                            <option value="A+">A+</option>
                            <option value="A-">A-</option>
                            <option value="B+">B+</option>
                            <option value="B-">B-</option>
                            <option value="AB+">AB+</option>
                            <option value="AB-">AB-</option>
                            <option value="O+">O+</option>
                            <option value="O-">O-</option>
                          </select>
                          {errors.blood_group && (
                            <p className="mt-1 text-sm text-red-600">{errors.blood_group.message}</p>
                          )}
                        </div>

                        <div>
                          <label htmlFor="emergency_contact_number" className="block text-sm font-medium text-gray-700 mb-1">
                            Emergency Contact Number
                          </label>
                          <input
                            id="emergency_contact_number"
                            type="tel"
                            {...register('emergency_contact_number')}
                            placeholder="e.g. +91 9876543210"
                            className="block w-full px-3 py-2 border border-gray-300 rounded-lg text-sm bg-white shadow-sm focus:outline-none focus:ring-2 focus:ring-yellow-500 focus:border-yellow-500"
                          />
                          {errors.emergency_contact_number && (
                            <p className="mt-1 text-sm text-red-600">{errors.emergency_contact_number.message}</p>
                          )}
                        </div>

                        <div>
                          <label htmlFor="address" className="block text-sm font-medium text-gray-700 mb-1">
                            Residential Address
                          </label>
                          <input
                            id="address"
                            type="text"
                            {...register('address')}
                            placeholder="House/Flat No, Street, City, Pincode"
                            className="block w-full px-3 py-2 border border-gray-300 rounded-lg text-sm bg-white shadow-sm focus:outline-none focus:ring-2 focus:ring-yellow-500 focus:border-yellow-500"
                          />
                          {errors.address && (
                            <p className="mt-1 text-sm text-red-600">{errors.address.message}</p>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="border-t border-gray-200 pt-5">
                      <h3 className="text-base font-semibold text-gray-900">Change Password</h3>
                      <p className="mt-0.5 text-sm text-gray-500 mb-4">Leave blank if you don&apos;t want to change your password</p>

                      <div className="grid grid-cols-1 gap-5 sm:grid-cols-3">
                        <div>
                          <label htmlFor="current_password" className="block text-sm font-medium text-gray-700 mb-1">
                            Current Password
                          </label>
                          <div className="relative">
                            <input
                              id="current_password"
                              type={showCurrentPassword ? 'text' : 'password'}
                              {...register('current_password')}
                              className="block w-full px-3 py-2 pr-12 border border-gray-300 rounded-lg text-sm bg-white shadow-sm focus:outline-none focus:ring-2 focus:ring-yellow-500 focus:border-yellow-500"
                            />
                            <button
                              type="button"
                              onClick={() => setShowCurrentPassword(prev => !prev)}
                              className="absolute inset-y-0 right-3 flex items-center text-xs font-medium text-gray-500 hover:text-gray-700"
                            >
                              {showCurrentPassword ? 'Hide' : 'Show'}
                            </button>
                          </div>
                          {errors.current_password && (
                            <p className="mt-1 text-sm text-red-600">{errors.current_password.message}</p>
                          )}
                        </div>

                        <div>
                          <label htmlFor="new_password" className="block text-sm font-medium text-gray-700 mb-1">
                            New Password
                          </label>
                          <div className="relative">
                            <input
                              id="new_password"
                              type={showNewPassword ? 'text' : 'password'}
                              {...register('new_password')}
                              className="block w-full px-3 py-2 pr-12 border border-gray-300 rounded-lg text-sm bg-white shadow-sm focus:outline-none focus:ring-2 focus:ring-yellow-500 focus:border-yellow-500"
                            />
                            <button
                              type="button"
                              onClick={() => setShowNewPassword(prev => !prev)}
                              className="absolute inset-y-0 right-3 flex items-center text-xs font-medium text-gray-500 hover:text-gray-700"
                            >
                              {showNewPassword ? 'Hide' : 'Show'}
                            </button>
                          </div>
                          {errors.new_password && (
                            <p className="mt-1 text-sm text-red-600">{errors.new_password.message}</p>
                          )}
                        </div>

                        <div>
                          <label htmlFor="confirm_password" className="block text-sm font-medium text-gray-700 mb-1">
                            Confirm New Password
                          </label>
                          <div className="relative">
                            <input
                              id="confirm_password"
                              type={showConfirmPassword ? 'text' : 'password'}
                              {...register('confirm_password')}
                              className="block w-full px-3 py-2 pr-12 border border-gray-300 rounded-lg text-sm bg-white shadow-sm focus:outline-none focus:ring-2 focus:ring-yellow-500 focus:border-yellow-500"
                            />
                            <button
                              type="button"
                              onClick={() => setShowConfirmPassword(prev => !prev)}
                              className="absolute inset-y-0 right-3 flex items-center text-xs font-medium text-gray-500 hover:text-gray-700"
                            >
                              {showConfirmPassword ? 'Hide' : 'Show'}
                            </button>
                          </div>
                          {errors.confirm_password && (
                            <p className="mt-1 text-sm text-red-600">{errors.confirm_password.message}</p>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex justify-end pt-2 border-t border-gray-100">
                      <button
                        type="submit"
                        disabled={loading}
                        className="btn-primary flex items-center justify-center disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {loading ? 'Saving...' : 'Save Changes'}
                      </button>
                    </div>
                  </form>
                </div>
              </div>
            )}

            {/* Leave Management Tab for Employees */}
            {activeTab === 'leaves' && !isAdmin && (
              <div className="bg-white shadow sm:rounded-lg p-6">
                <LeaveSection />
              </div>
            )}

            {/* Payroll Tab for Employees */}
            {activeTab === 'payroll' && !isAdmin && (
              <div className="bg-white shadow sm:rounded-lg p-6">
                <PayrollSection />
              </div>
            )}

            {/* Attendance Tab for Employees */}
            {activeTab === 'attendance' && !isAdmin && (
              <div className="bg-white shadow sm:rounded-lg px-2 py-4 sm:p-6 mb-8 mt-2 lg:mt-0">
                <EmployeeAttendanceTab />
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
