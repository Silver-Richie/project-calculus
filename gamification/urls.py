"""
Calculus Bridge - Gamification URL routing.
"""

from django.urls import path

from . import auth_views
from .views import (
    landing_page, get_curriculum_api, get_diagnostic_api, submit_diagnostic_api, set_faculty_api,
    session_api, submit_session_api, leave_session_api, complete_node_api,
    save_attempt_history_api, topic_history_api, attempt_history_api,
    save_practice_history_api, practice_history_api, ranked_history_api,
    free_practice_catalog_api, free_practice_start_api, trial_quiz_api,
    set_campus_api, set_avatar_api, leaderboard_api, shop_api, shop_buy_api, shop_equip_api,
    ranked_start_api, ranked_question_api, ranked_answer_api, ranked_leave_api, ranked_forfeit_api,
    manifest_view, service_worker_view, offline_view, reminder_google_view, reminder_ics_view, tutorial_done_api,
    tutorial_reset_api,
)

app_name = 'gamification'

urlpatterns = [
    path('', landing_page, name='home'),

    # PWA (dilayani dari akar situs agar cakupan service worker = seluruh situs) & pengingat kalender
    path('manifest.webmanifest', manifest_view, name='pwa_manifest'),
    path('sw.js', service_worker_view, name='pwa_sw'),
    path('offline/', offline_view, name='pwa_offline'),
    path('pengingat/google/', reminder_google_view, name='reminder_google'),
    path('pengingat.ics', reminder_ics_view, name='reminder_ics'),

    # Autentikasi & onboarding (templates/auth/)
    path('auth/', auth_views.splash, name='auth_splash'),
    path('auth/masuk/', auth_views.login_view, name='auth_login'),
    path('auth/daftar/', auth_views.register_view, name='auth_register'),
    path('auth/keluar/', auth_views.logout_view, name='auth_logout'),
    path('auth/fakultas/', auth_views.faculty_select, name='auth_faculty'),
    path('auth/tes-awal/', auth_views.diagnostic_offer, name='auth_diagnostic_offer'),
    path('auth/tes-awal/mulai/', auth_views.diagnostic_test, name='auth_diagnostic_test'),
    path('auth/tes-awal/hasil/', auth_views.diagnostic_result, name='auth_diagnostic_result'),

    # API
    path('api/coba-soal/', trial_quiz_api, name='trial_quiz_api'),
    path('api/curriculum/', get_curriculum_api, name='curriculum_api'),
    path('api/latihan-bebas/', free_practice_catalog_api, name='free_practice_catalog'),
    path('api/latihan-bebas/mulai/', free_practice_start_api, name='free_practice_start'),
    path('api/diagnostic/', get_diagnostic_api, name='diagnostic_api'),
    path('api/diagnostic/submit/', submit_diagnostic_api, name='submit_diagnostic_api'),
    path('api/profile/faculty/', set_faculty_api, name='set_faculty_api'),
    path('api/profile/campus/', set_campus_api, name='set_campus_api'),
    path('api/profile/avatar/', set_avatar_api, name='set_avatar_api'),
    path('api/peringkat/', leaderboard_api, name='leaderboard_api'),
    path('api/tutorial/selesai/', tutorial_done_api, name='tutorial_done'),
    path('api/tutorial/ulang/', tutorial_reset_api, name='tutorial_reset'),
    path('api/ranked/mulai/', ranked_start_api, name='ranked_start'),
    path('api/ranked/<int:match_id>/soal/', ranked_question_api, name='ranked_question'),
    path('api/ranked/<int:match_id>/jawab/', ranked_answer_api, name='ranked_answer'),
    path('api/ranked/<int:match_id>/keluar-tab/', ranked_leave_api, name='ranked_leave'),
    path('api/ranked/<int:match_id>/menyerah/', ranked_forfeit_api, name='ranked_forfeit'),
    path('api/toko/', shop_api, name='shop_api'),
    path('api/toko/beli/', shop_buy_api, name='shop_buy_api'),
    path('api/toko/pakai/', shop_equip_api, name='shop_equip_api'),
    path('api/session/<int:session_id>/', session_api, name='session_api'),
    path('api/session/<int:session_id>/submit/', submit_session_api, name='submit_session_api'),
    path('api/session/<int:session_id>/keluar-tab/', leave_session_api, name='leave_session_api'),
    path('api/session/<int:session_id>/riwayat/', save_attempt_history_api, name='save_attempt_history_api'),
    path('api/riwayat/topik/<slug:slug>/', topic_history_api, name='topic_history_api'),
    path('api/riwayat/latihan/', practice_history_api, name='practice_history_api'),
    path('api/riwayat/latihan/simpan/', save_practice_history_api, name='save_practice_history_api'),
    path('api/ranked/riwayat/', ranked_history_api, name='ranked_history_api'),
    path('api/riwayat/<int:record_id>/', attempt_history_api, name='attempt_history_api'),
    path('api/progress/node/', complete_node_api, name='complete_node_api'),
]
