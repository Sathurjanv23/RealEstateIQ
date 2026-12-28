import Head from 'next/head';
import { useEffect } from 'react';
import { useRouter } from 'next/router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { Brain, AlertCircle } from 'lucide-react';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { useAuth } from '../../context/AuthContext';
import { adminService } from '../../services/services';
import { MlModel } from '../../types';

const STATUS_COLORS: Record<string, string> = {
  production: 'badge-green',
  development: 'badge-forest',
  staging: 'badge-gold',
  archived: 'badge-rose',
};

function formatCurrencyMetric(val: unknown): string {
  const num = Number(val);
  return val != null && Number.isFinite(num) ? `Rs. ${Math.round(num).toLocaleString()}` : '—';
}

function formatDecimalMetric(val: unknown, prefix = ''): string {
  const num = Number(val);
  return val != null && Number.isFinite(num) ? `${prefix}${num.toFixed(4)}` : '—';
}

export default function AdminModelsPage() {
  const router = useRouter();
  const { isAuthenticated, isAdmin, isLoading } = useAuth();
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!isLoading && (!isAuthenticated || !isAdmin)) router.push('/dashboard');
  }, [isLoading, isAuthenticated, isAdmin, router]);

  const { data, isLoading: loading, isError, refetch } = useQuery({
    queryKey: ['mlModels'],
    queryFn: adminService.getMlModels,
    enabled: isAdmin,
  });

  const models: MlModel[] = data?.data?.data?.models || [];

  const statusMutation = useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) => adminService.updateModelStatus(id, status),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['mlModels'] });
      toast.success('Model status updated.');
    },
    onError: () => toast.error('Failed to update status.'),
  });

  if (isLoading || !isAdmin) return null;

  return (
    <>
      <Head><title>AI Models — Admin RealEstateIQ</title></Head>
      <DashboardLayout title="Model Registry">
        <div className="space-y-6 animate-fade-in max-w-6xl mx-auto">
          <div>
            <h2 className="text-2xl font-black text-white">AI Model Registry</h2>
            <p className="text-[#94A3B8] text-xs mt-1">Registered ML models and recorded evaluation metrics</p>
          </div>

          {isError ? (
            <div className="luxury-glass-card p-10 text-center space-y-3 border border-rose-500/30">
              <AlertCircle size={36} className="text-rose-400 mx-auto" />
              <p className="text-white font-bold text-sm">Failed to load registered models.</p>
              <button type="button" onClick={() => refetch()} className="btn-secondary text-xs py-2 px-4">
                Retry
              </button>
            </div>
          ) : loading ? (
            <div className="space-y-4">
              {[...Array(2)].map((_, i) => (
                <div key={i} className="skeleton h-48 rounded-2xl" />
              ))}
            </div>
          ) : models.length === 0 ? (
            <div className="card-premium p-16 text-center bg-[#0B1722] border border-[#162E40]">
              <Brain size={48} className="text-[#1E3A4E] mx-auto mb-4" />
              <p className="text-white font-bold">No models registered yet.</p>
            </div>
          ) : (
            <div className="space-y-4">
              {models.map((model) => (
                <div key={model._id} className="luxury-glass-card p-6">
                  <div className="flex items-start justify-between flex-wrap gap-4">
                    <div>
                      <div className="flex items-center gap-3 mb-2">
                        <h3 className="font-serif font-bold text-white text-base">{model.modelName}</h3>
                        <span className={STATUS_COLORS[model.status] || 'badge-gold'}>{model.status}</span>
                      </div>
                      <p className="text-[#DFBA73] text-xs font-mono font-bold mb-1">{model.version} · {model.algorithm}</p>
                      <p className="text-neutral-400 text-xs">
                        Dataset: {model.datasetVersion || '—'} · Trained:{' '}
                        {model.trainingDate ? new Date(model.trainingDate).toLocaleDateString() : '—'}
                        {' '}· Train: {model.trainSize ?? '—'} / Test: {model.testSize ?? '—'} rows
                      </p>
                    </div>
                    <select
                      aria-label={`Status for model ${model.version}`}
                      disabled={statusMutation.isPending}
                      value={model.status}
                      onChange={(e) => statusMutation.mutate({ id: model._id, status: e.target.value })}
                      className="input-field text-xs py-2 w-auto bg-[#090D14] border-white/[0.12] text-white focus:border-[#DFBA73] disabled:opacity-50"
                    >
                      {['development', 'staging', 'production', 'archived'].map((s) => (
                        <option key={s} value={s} className="capitalize">{s}</option>
                      ))}
                    </select>
                  </div>

                  {/* Metrics */}
                  <div className="grid grid-cols-2 md:grid-cols-6 gap-3 mt-5">
                    {[
                      { label: 'MAE', value: formatCurrencyMetric(model.metrics?.mae) },
                      { label: 'RMSE', value: formatCurrencyMetric(model.metrics?.rmse) },
                      { label: 'Raw R²', value: formatDecimalMetric(model.metrics?.r2) },
                      { label: 'Log R²', value: formatDecimalMetric(model.metrics?.log_r2) },
                      { label: 'CV R² Mean', value: formatDecimalMetric(model.metrics?.cv_r2_mean) },
                      { label: 'CV R² Std', value: formatDecimalMetric(model.metrics?.cv_r2_std, '±') },
                    ].map((m) => (
                      <div key={m.label} className="p-3 rounded-xl bg-[#090D14] border border-white/[0.08] text-center">
                        <p className="text-[10px] uppercase font-bold text-neutral-400 mb-1">{m.label}</p>
                        <p className="text-sm font-bold text-white">{m.value}</p>
                      </div>
                    ))}
                  </div>

                  {/* Feature importance bar */}
                  {model.featureImportance && Object.keys(model.featureImportance).length > 0 && (
                    <div className="mt-5 pt-4 border-t border-white/[0.08]">
                      <p className="text-xs font-bold text-white mb-2">Feature Importance Breakdown</p>
                      <div className="space-y-1.5">
                        {Object.entries(model.featureImportance)
                          .filter(([, val]) => Number.isFinite(Number(val)))
                          .sort(([, a], [, b]) => Number(b) - Number(a))
                          .slice(0, 5)
                          .map(([feat, val]) => {
                            const numericVal = Number(val);
                            return (
                              <div key={feat} className="flex items-center gap-3 text-xs">
                                <span className="w-28 text-neutral-400 truncate">{feat}</span>
                                <div className="flex-1 feature-bar">
                                  <div className="feature-bar-fill" style={{ width: `${Math.min(100, Math.max(0, Math.round(numericVal * 100)))}%` }} />
                                </div>
                                <span className="text-[#DFBA73] font-bold w-12 text-right">{(numericVal * 100).toFixed(1)}%</span>
                              </div>
                            );
                          })}
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </DashboardLayout>
    </>
  );
}
