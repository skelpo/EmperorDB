<?php

namespace EmperorDB\Statamic;

use Statamic\Statamic;

final class ServiceProvider extends \Illuminate\Support\ServiceProvider
{
    public function register(): void
    {
        $this->app->singleton(EntryTable::class, fn () => new EntryTable(config('emperor.directory'), config('emperor.library')));
        Statamic::repository(\Statamic\Contracts\Entries\EntryRepository::class, EntryRepository::class);
        \Statamic\Facades\Stache::exclude('entries');
    }
}
